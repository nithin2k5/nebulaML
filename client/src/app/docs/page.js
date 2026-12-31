import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { SUPPORT_EMAIL } from "@/lib/config";
import { allowances, plans } from "@/lib/plans";
import { cn } from "@/lib/utils";
import Footer from "../home/Footer";
import Header from "../home/Header";
import { API_REFERENCE, REPOSITORY } from "../home/data/links";
import { modelCount } from "../home/data/registry";
import s from "../home/home.module.css";
import Code from "./Code";
import Contents from "./Contents";
import { event, install, predict, readText, verify } from "./samples";
import { groups } from "./sections";

const description = "How to label images, train a model, call it from your code and run Seefold on your own server.";

export const metadata = {
  title: "Docs · Seefold",
  description,
  openGraph: { title: "Seefold docs", description, type: "website", siteName: "Seefold" },
};

const link = "font-medium text-primary underline underline-offset-4 hover:text-deep";

function A({ href, children }) {
  return href.startsWith("http") || href.startsWith("mailto:")
    ? <a href={href} className={link} {...(href.startsWith("http") && { target: "_blank", rel: "noreferrer" })}>{children}</a>
    : <Link href={href} className={link}>{children}</Link>;
}
const C = ({ children }) => <code className="rounded-sm bg-[#f4f7fe] px-1 py-0.5 font-mono text-[.875em] [overflow-wrap:anywhere]">{children}</code>;

/** Names and what they mean, one to a row. */
function Rows({ items, code }) {
  return (
    <dl className="mt-6 border-t">
      {items.map(([name, text]) => (
        <div key={name} className="grid gap-x-8 gap-y-1 border-b py-3.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
          <dt className={cn("min-w-0 font-medium", code && "pt-0.5 font-mono text-sm [overflow-wrap:anywhere]")}>{name}</dt>
          <dd className="text-muted-foreground">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

const Steps = ({ children }) => <ol className="mt-5 max-w-[42em] list-decimal space-y-2.5 pl-6 text-[17px] leading-relaxed marker:font-medium marker:tabular-nums marker:text-primary">{children}</ol>;
const Heading = ({ children }) => <h4 className="!mt-10 text-lg font-semibold tracking-[-.02em]">{children}</h4>;

// What each topic says, by the ids in sections.js.
const content = {
  "quick-start": <>
    <p>A project holds your images, their labels and every model trained on them. This is the shortest way from photos to predictions.</p>
    <Steps>
      <li><A href="/register">Create an account</A>. There is no password: each time you sign in, we email you a code.</li>
      <li>Choose <A href="/project/new">New project</A> and add your images. A folder or a video works too.</li>
      <li>Name the project and list the objects you want to find. These are your classes.</li>
      <li>In <b>Annotate</b>, draw a box around every object and choose its class.</li>
      <li>In <b>Version</b>, split the images into training, validation and test sets, then generate a version.</li>
      <li>In <b>Train</b>, choose the version and the <b>Balanced</b> preset, then start the run. You can close the page while it trains.</li>
      <li>In <b>Deploy</b>, make the finished model live, create an API key and <a href="#prediction-api" className={link}>send it an image</a>.</li>
    </Steps>
  </>,

  roles: <>
    <p>Invite people under <b>Team</b> and give each one a role. Every role can also do what the roles below it can.</p>
    <Rows items={[
      ["Owner", "Created the project. Only the owner can delete it, and it counts toward the owner’s plan."],
      ["Admin", "Imports labeled datasets, edits classes, freezes versions, trains, deploys, publishes, and manages webhooks and the team."],
      ["Annotator", "Uploads images and videos, labels them, checks dataset health and reviews uncertain predictions."],
      ["Viewer", "Opens the project and calls its live model."],
    ]} />
    <p>An invitation works once and for seven days. You can cancel it in <b>Team</b> until it is used, and removing someone also ends any invitation they still have.</p>
    <p>An API key acts as the account that made it, with the same role in each project.</p>
  </>,

  "plan-limits": <>
    <p>Every plan has the same features. When you reach a limit, only the next addition is refused. Nothing you already have is removed.</p>
    <Rows items={plans.map(plan => [plan.name, allowances(plan).map(([amount, label]) => amount + " " + label).join(", ")])} />
    <p>A shared project counts toward its owner’s plan. The owner gets an email when 80% of a limit is used, unless alerts are off in their profile. See <A href="/pricing">pricing</A>.</p>
  </>,

  "add-images": <>
    <p>Add images when you create a project, or later in <b>Upload</b>. You can drop a whole folder.</p>
    <Rows items={[
      ["Images", "JPG, PNG, GIF, BMP or WebP, up to 50 MB each."],
      ["Video", "MP4, MOV, AVI, MKV or WebM. One frame is kept from every 30 unless you change the gap, up to 500 frames per video."],
      ["Labeled dataset", "A ZIP with images and YOLO or COCO labels. Needs the admin role."],
    ]} />
    <p>YOLO and COCO are recognized for you. A new project takes its classes from the ZIP: from <C>data.yaml</C>, <C>classes.txt</C> or <C>obj.names</C> for YOLO, and from the categories in use for COCO. If a YOLO ZIP has no names, you are asked for them.</p>
    <p>In a project that already has classes, labels are matched by class name. If a YOLO ZIP has no names, or has one the project doesn’t, its class numbers are used, so your classes must be in the same order. Labels that match no class are left out, and you see how many.</p>
  </>,

  "label-images": <>
    <p>Boxes are enough to find objects. Draw polygons if you want a model that outlines their exact shape.</p>
    <Rows items={[
      ["Box", "Drag across an object."],
      ["Polygon", "Click around the object, then click the first point."],
      ["Smart select", "Point at an object to see its outline and click to label it, or drag a rough box around it."],
      ["Find by text", "Type what to look for, such as “red shirt”, and a model suggests boxes."],
      ["Keypoint", "Click to place a point. Points are saved, but no model here trains on them."],
    ]} />
    <p><b>Smart select</b> is the quickest way to mark most objects. A click suits objects that stand out. Drag a box around those that are crowded, partly hidden or hard to tell from the background. If the outline has only a part or too much, press <C>F</C> for another size, <C>Shift</C>-click what is missing, or right-click what should not be in it. Choose <b>Save box</b> to get a tight box instead of an outline.</p>
    <p>To correct a label, choose <b>Select</b> and click it. Drag its handles to resize it, or choose another class to change it.</p>
    <p>You can also label many images at once: by class name, which needs no training, or with a model you already have. It only fills images you have not labeled yourself.</p>
    <p>What a model proposes has a dashed line and shows how sure the model is. Press <C>N</C> to go through the proposals, <C>Enter</C> to accept one and <C>Delete</C> to reject it. <C>A</C> accepts the rest, approves the image and opens the next. Do check them: a model learns from wrong labels as readily as from right ones.</p>
    <Heading>Keyboard shortcuts</Heading>
    <Rows items={[
      ["1 to 9", "Choose a class, also for the selected label"], ["A", "Approve the image and open the next"], ["S", "Save"], ["← and →", "Previous and next image"],
      ["N", "Next suggestion"], ["Enter", "Accept the suggestion"], ["Delete", "Remove the selected label, or the one drawn last"],
      ["Scroll", "Zoom where the pointer is"], ["Space + drag", "Move the photo"], ["0", "Show the whole photo"], ["H", "Hide or show the labels"],
      ["Ctrl or ⌘ + Z", "Undo. Add Shift to redo"], ["Ctrl or ⌘ + C, V", "Copy the labels, then paste them on another image"],
      ["Esc", "Cancel the shape you are drawing"], ["?", "Help"],
    ]} />
  </>,

  "dataset-health": <>
    <p><b>Health</b> looks for problems that hold a model back: classes with few examples, blurred or damaged files, and duplicates. It is worth a look before every version.</p>
    <p>Copies of the same file are found right away. To find the same subject in different shots, first build the search index in <b>Images</b>.</p>
  </>,

  "dataset-versions": <>
    <p>A version is a frozen copy of your images and labels. Training always uses a version, so you can tell exactly which data made a model, even after you change the labels.</p>
    <Steps>
      <li>Give every image at least one label. A version can’t be generated until then.</li>
      <li>Set the split. Training images teach the model, validation images tune it, and test images measure it.</li>
      <li>Choose the task. It can’t be changed later.</li>
      <li>Turn on augmentations if you want them. Each one changes about half of the training images. Validation and test images are never changed.</li>
    </Steps>
    <Rows items={[
      ["Object detection", "Finds objects and draws a box around each."],
      ["Segmentation", "Outlines objects. Needs polygon labels: a box is used as a plain rectangle."],
      ["Text recognition", "Reads what is written inside a box. Type the text next to each box when you label."],
    ]} />
    <p>From the same page you can download your labels as YOLO, COCO, Pascal VOC, CSV or CreateML.</p>
  </>,

  "train-model": <>
    <p>Choose a version, then a preset or your own settings. The dataset is checked before the run starts, and anything that would make it fail is listed.</p>
    <Rows items={[
      ["Fast", "YOLOv8 N, up to 25 epochs at 416 px. Good for checking that your labels work."],
      ["Balanced", "YOLOv8 S, up to 100 epochs at 640 px. A sensible first real model."],
      ["Accurate", "YOLOv8 M, up to 300 epochs at 1,024 px. The slowest of the three."],
    ]} />
    <p>There are {modelCount} models in the <A href="/#models">catalog</A>. Check the license before you build a product: YOLO models are AGPL-3.0, while Seefold Detect, RT-DETR, D-FINE and the torchvision models have permissive licenses. A project can be set to allow only permissive ones.</p>
    <p><b>Seefold Detect</b> is our own detector, in three sizes. It has no ready-made weights, so train it on your project before you use it.</p>
    <p>When a run ends, whoever started it gets an email. If the project has a live model, the email says <a href="#safe-upgrades" className={link}>how the new one compares</a>. Two runs can train at the same time on one server.</p>
  </>,

  "evaluate-model": <>
    <p><b>Evaluate</b> runs a finished model on labeled images and shows what it got wrong. Use the test set, which the model has never seen. By default it scores up to 500 images.</p>
    <Rows items={[
      ["Invented", "Found an object where there is none. Add images like these with only the real objects labeled."],
      ["Wrong class", "Found the object but named it wrong. Those classes need clearer examples."],
      ["Loose box", "Right object, but the box fits badly. Check how tightly your labels are drawn."],
      ["Duplicate", "Marked the same object twice."],
      ["Missed", "Did not find a labeled object."],
    ]} />
    <p>The same page suggests a confidence threshold, and compares two runs class by class so you can see whether a new model is really better.</p>
  </>,

  "live-model": <>
    <p>Each project has one permanent address for predictions. You decide which model answers there. When you switch to a better one, your code stays the same.</p>
    <Steps>
      <li>Open <b>Deploy</b>, choose a finished run and make it live. This needs the admin role.</li>
      <li>Create an API key and copy it. It is shown only once.</li>
      <li>Send images to the address shown there.</li>
    </Steps>
    <p>If a new model does worse, make the earlier one live again. A model can’t be deleted while it is live. Text recognition models can’t go live: use <a href="#read-text" className={link}>the reading address</a> instead.</p>
  </>,

  "safe-upgrades": <>
    <p>A higher score doesn’t always mean a better model for you: it can improve on average and still get worse at the one class you care about. So when a run finishes and the project has a live model, Seefold compares the two and emails the result to whoever started the run. You can also start a comparison in <b>Deploy</b>.</p>
    <p>Both models look at the same test images, up to 500, with today’s labels. Images that either model has trained on are left out, because a model always does better on those.</p>
    <Rows items={[
      ["Better", "At least one class, or all of them together, clearly improved, and none got clearly worse."],
      ["No clear difference", "The images show no real change either way."],
      ["Worse", "A class got clearly worse. The new model can still go live, but only if an admin confirms it."],
      ["Not enough evidence", "There are too few test images, or a drop that could be chance. The page says which classes need more."],
    ]} />
    <p>Aim for at least 20 test images of every class. In <b>Comparison settings</b>, set the confidence your code sends, and untick classes that are allowed to get worse. A new model never goes live by itself.</p>
  </>,

  "prediction-api": <>
    <p>Send an image as form data, with your key in the <C>X-API-Key</C> header. Copy the address with your project’s ID from <b>Deploy</b>.</p>
    <Code label="prediction request" samples={predict} />
    <p>Keep the key on your server. Anyone who reads it in a web page or an app can use your account.</p>
    <Heading>What you can send</Heading>
    <Rows code items={[
      ["file", "The image, up to 10 MB. Required."],
      ["confidence", "Leave out detections below this score, from 0 to 1. The default is 0.25."],
      ["iou", "How much two boxes may overlap before one is dropped, from 0 to 1. The default is 0.45."],
    ]} />
    <Heading>What you get back</Heading>
    <Rows code items={[
      ["job_id", "The run that answered. It changes when you make another model live."],
      ["num_detections", "How many objects were found."],
      ["detections[].class_name", "The class of the object."],
      ["detections[].confidence", "How sure the model is, from 0 to 1."],
      ["detections[].bbox", <>Left, top, right and bottom, in pixels. Photos with rotation data are turned upright first, so measure on the upright photo.</>],
    ]} />
    <Heading>When it fails</Heading>
    <p>Errors come with a <C>detail</C> message.</p>
    <Rows code items={[
      ["400", "The file is not an image."],
      ["401", "The key is missing, wrong or revoked."],
      ["403", "This account is not in the project."],
      ["404", "There is no project with this ID."],
      ["409", "The project has no live model yet."],
      ["413", "The image is larger than 10 MB."],
      ["422", "A value is missing or out of range."],
      ["429", "More than 120 requests in a minute from one IP address. Wait and try again."],
    ]} />
    <p>To call one particular run, or up to 20 images at once, use the inference addresses in the <A href={API_REFERENCE}>full API reference</A>.</p>
  </>,

  "read-text": <>
    <p>A text recognition model can read numbers or words from photos, such as serial numbers. It usually works with a second model that finds where the text is.</p>
    <Code label="reading request" samples={readText} />
    <p>Send up to 10 photos of the same text and the readings are combined. If you send <C>expected</C>, the <C>status</C> is <C>match</C>, <C>mismatch</C> or <C>unreadable</C>. An unsure reading is never reported as a mismatch, and <C>needs_verification</C> tells you when a person should look. The <A href={REPOSITORY + "/blob/HEAD/docs/heat-number-ocr.md"}>text recognition guide</A> covers labeling and training.</p>
  </>,

  "export-model": <>
    <p>To run a model without calling the API, export it in <b>Deploy</b> and copy the file to your device. YOLO models can be exported to ONNX, TensorRT and Core ML there, and to more formats through the <A href={API_REFERENCE}>API</A>. Other model families can’t be exported yet.</p>
    <p>A TensorRT export has to be made on a computer with an NVIDIA GPU.</p>
  </>,

  "improve-model": <>
    <p><b>Monitor</b> shows how often your model is used, how sure it is and which classes it finds. After 20 predictions it also compares recent ones with earlier ones, and warns you when they look different. That often means the images have changed and the model needs newer examples.</p>
    <Heading>Learn from uncertain images</Heading>
    <p>An admin can turn on <b>Save uncertain images for review</b> in <b>Deploy</b>. The live model then keeps images it was unsure about, and they wait under <b>Active learning</b> until somebody approves or corrects them. Only then do they join the project and count toward the plan.</p>
    <p>It is off by default. Tell the people whose images you process before you turn it on. At most 200 images wait at a time, and each is deleted after 30 days.</p>
    <Heading>Retrain automatically</Heading>
    <p>Under <b>Active learning</b>, you can start a new run each time enough labels have been added. It never replaces your live model: it is <a href="#safe-upgrades" className={link}>compared with it</a>, and you choose when to switch.</p>
  </>,

  webhooks: <>
    <p>A webhook tells your own server when something happens in a project. Add one under <b>Webhooks</b>. The address must use https and be reachable from the internet. Redirects are not followed, so give the final address.</p>
    <Rows code items={[
      ["training.completed", "A run finished."],
      ["training.failed", "A run stopped with an error."],
      ["drift.detected", "Recent predictions look different from earlier ones."],
      ["autoretrain.triggered", "Automatic retraining started a run."],
      ["model.checked", "A new model was compared with the live one. Includes the verdict and the counts for each class."],
    ]} />
    <Code label="webhook event" samples={event} />
    <Heading>Check that a request is genuine</Heading>
    <p>Each webhook has a secret, shown once when you create it. Every request is signed with it in the <C>X-Seefold-Signature</C> header. Check the signature against the body exactly as it arrived, before you parse it.</p>
    <Code label="signature check" samples={verify} />
    <p>Answer with a 2xx status within 10 seconds. If your server is unreachable, too slow or answers with a 5xx status, the request is sent up to three times. A webhook that fails five events in a row is switched off until you turn it on again. A retry has the same <C>delivery_id</C>, so you can ignore repeats.</p>
  </>,

  "publish-dataset": <>
    <p><b>Publish</b> puts a frozen version on a public page that anyone with the link can open. You choose the title, the license and whether visitors can download the files. The project’s own name stays private.</p>
    <p>Revoking the link closes the page. It can’t take back files that somebody already downloaded.</p>
  </>,

  install: <>
    <p>Seefold is open source under the MIT license. You need Python 3.11 or newer, Node.js 18 or newer, and a running MySQL 8 server. An NVIDIA GPU makes training much faster but is not required.</p>
    <Code label="install commands" samples={install} />
    <Steps>
      <li>Set <C>DB_USER</C> and <C>DB_PASSWORD</C> to your MySQL account. The database and its tables are created for you.</li>
      <li>Set <C>SECRET_KEY</C> to a long random value, and keep it the same. Without it, everyone is signed out at each restart.</li>
      <li>Fill in the <C>SMTP_</C> settings to send email. To try things out without email, leave <C>SMTP_HOST</C> empty: sign-in codes are then written to the server log.</li>
      <li>Open <C>http://localhost:3000</C>. The API runs on port 8000.</li>
    </Steps>
  </>,

  settings: <>
    <p>These go in <C>server/.env</C>. Restart the server after a change.</p>
    <Rows code items={[
      ["ENFORCE_PLAN_LIMITS", "Set to false to remove every plan limit."],
      ["FRONTEND_URL", "The address of your site, used for links in emails."],
      ["CORS_ORIGINS", "The addresses allowed to call the API from a browser, separated by commas."],
      ["ENABLE_HSTS", "Set to true once your site is served over https."],
      ["ANTHROPIC_API_KEY", "Lets the assistant answer with Claude. Without it, the assistant only knows a few set answers."],
      ["TRAINING_QUEUE", <>Set to true to train in separate worker processes. The <A href={REPOSITORY + "#optional-mysql-training-workers"}>worker guide</A> explains how to start them.</>],
    ]} />
    <p>The website reads two settings when it is built: <C>NEXT_PUBLIC_API_URL</C>, the address of your API, and <C>NEXT_PUBLIC_SUPPORT_EMAIL</C>.</p>
  </>,
};

const starts = [
  ["Train your first model", "Seven steps, no code", "#quick-start"],
  ["Call a model from your code", "cURL, Python and JavaScript", "#prediction-api"],
  ["Run your own server", "Open source, MIT license", "#install"],
];

export default function DocsPage() {
  return (
    <div className={s.home} id="top">
      <a href="#main" className={s.skip}>Skip to content</a>
      <Header home={false} />
      <main id="main" className={s.wrap}>
        <div className="grid gap-x-16 gap-y-10 pb-[clamp(44px,6vw,88px)] pt-[clamp(48px,7vw,112px)] lg:grid-cols-2 lg:items-end">
          <div>
            <h1 className={s.h2}>Docs</h1>
            <p className={cn(s.lead, "mt-6 text-balance")}>Everything from the first upload to a model your own software can call.</p>
          </div>
          <ul className="border-t border-foreground">
            {starts.map(([title, text, href]) => (
              <li key={href}>
                <a href={href} className="group flex items-center justify-between gap-5 border-b py-4 hover:text-primary">
                  <span><span className="block text-lg font-semibold tracking-[-.02em]">{title}</span><span className="text-muted-foreground">{text}</span></span>
                  <ArrowRight size={18} aria-hidden="true" className="shrink-0 transition-transform group-hover:translate-x-1" />
                </a>
              </li>
            ))}
          </ul>
        </div>

        <div className="border-foreground lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-x-[clamp(48px,7vw,112px)] lg:border-t">
          <Contents />
          <div className="min-w-0 max-w-[820px] pb-[clamp(72px,9vw,144px)]">
            {groups.map(({ title, topics }, index) => (
              <section key={title} aria-labelledby={"group-" + index} className="pt-[clamp(40px,4vw,64px)] [&+&]:mt-[clamp(40px,5vw,80px)] [&+&]:border-t [&+&]:border-foreground">
                <h2 id={"group-" + index} className="text-[clamp(32px,3.6vw,56px)] font-semibold leading-none tracking-[-.05em]">{title}</h2>
                {topics.map(([id, name]) => (
                  <article key={id} aria-labelledby={id} className="mt-14 [&>p]:mt-4 [&>p]:max-w-[42em] [&>p]:text-[17px] [&>p]:leading-relaxed [&_b]:font-semibold">
                    <h3 id={id} className="scroll-mt-36 text-[clamp(24px,2vw,30px)] font-semibold tracking-[-.04em] lg:scroll-mt-28">{name}</h3>
                    {content[id]}
                  </article>
                ))}
              </section>
            ))}
            <p className="mt-20 border-t pt-6 text-[17px]">Something missing or wrong? Write to <A href={"mailto:" + SUPPORT_EMAIL}>{SUPPORT_EMAIL}</A> or <A href={REPOSITORY + "/issues"}>open an issue</A>.</p>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
