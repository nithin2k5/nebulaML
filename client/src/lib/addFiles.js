// Adding images, videos and labeled ZIP files to a project.
import { API_ENDPOINTS } from "./config";

const MB = 1024 * 1024;
const IMAGES = ["image/jpeg", "image/png", "image/gif", "image/bmp", "image/webp"];
const VIDEOS = [".mp4", ".mov", ".avi", ".mkv", ".webm"];
export const ACCEPT = { media: [...IMAGES, ...VIDEOS].join(","), zip: ".zip" };

const extension = file => file.name.slice(file.name.lastIndexOf(".")).toLowerCase();

/** What each file is, and why some cannot be used. */
export function sortFiles(files) {
  const sorted = { images: [], videos: [], archives: [], problems: [] };
  for (const file of files) {
    if (file.name.startsWith(".")) continue; // .DS_Store and the like, from a folder
    if (extension(file) === ".zip") sorted.archives.push(file);
    else if (VIDEOS.includes(extension(file))) sorted.videos.push(file);
    else if (!IMAGES.includes(file.type)) sorted.problems.push(`${file.name} is not a supported format`);
    else if (file.size > 50 * MB) sorted.problems.push(`${file.name} is larger than 50 MB`);
    else sorted.images.push(file);
  }
  return sorted;
}

async function filesIn(entry) {
  if (entry.isFile) return [await new Promise((resolve, reject) => entry.file(resolve, reject))];
  const reader = entry.createReader(), files = [];
  // Each call returns some of the entries, and none at the end.
  for (let batch; (batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))).length;) {
    for (const child of batch) files.push(...await filesIn(child));
  }
  return files;
}

/** The dropped files, including those inside dropped folders. */
export async function droppedFiles(transfer) {
  // The entries have to be read before the first await, after which the list is empty.
  const entries = Array.from(transfer.items, item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some(entry => entry.isDirectory)) return Array.from(transfer.files);
  return (await Promise.all(entries.map(filesIn))).flat();
}

/** Send a request. Throws an Error with the status and a message to show. */
export async function send(url, token, body, signal) {
  const json = !(body instanceof FormData);
  let response;
  try {
    response = await fetch(url, {
      method: "POST", signal, headers: { Authorization: `Bearer ${token}`, ...(json && { "Content-Type": "application/json" }) },
      body: json ? JSON.stringify(body) : body,
    });
  } catch {
    throw new Error("The server could not be reached. Check your connection.");
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  const detail = Array.isArray(data.detail) ? data.detail.map(item => item.msg.replace("Value error, ", "")).join(". ") : data.detail;
  throw Object.assign(new Error(detail || "Something went wrong. Try again."), { status: response.status });
}

function form(fields) {
  const data = new FormData();
  Object.entries(fields).forEach(([key, value]) => data.append(key, value));
  return data;
}

/** Upload images in small groups. If one group fails, `rest` holds the files still to send. */
export async function uploadImages(id, token, files, onProgress, signal) {
  const result = { added: 0, problems: [], rest: [], error: null };
  for (let start = 0, end; start < files.length; start = end) {
    const data = new FormData();
    let bytes = 0;
    for (end = start; end < files.length && end - start < 20 && (end === start || bytes + files[end].size <= 50 * MB); end++) {
      bytes += files[end].size;
      data.append("files", files[end]);
    }
    try {
      const { uploaded, errors = [] } = await send(API_ENDPOINTS.DATASETS.UPLOAD(id), token, data, signal);
      result.added += uploaded;
      result.problems.push(...errors);
    } catch (error) {
      return { ...result, error, rest: files.slice(start) };
    }
    onProgress?.(end);
  }
  return result;
}

/** Turn one of every `gap` frames into an image. Returns how many were added. */
export async function addFrames(id, token, file, gap, signal) {
  const { extraction } = await send(API_ENDPOINTS.VIDEO.EXTRACT_FRAMES, token,
    form({ file, dataset_id: id, frame_interval: gap, max_frames: 500 }), signal);
  return extraction.frames_extracted;
}

/** Add a ZIP of labeled images. Status 422 means the project needs classes first. */
export const importArchive = (id, token, file, signal) =>
  send(API_ENDPOINTS.DATASETS.IMPORT(id), token, form({ file, format_type: "auto" }), signal);
