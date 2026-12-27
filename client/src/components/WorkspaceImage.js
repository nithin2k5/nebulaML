import { forwardRef } from "react";

// Workspace images use signed URLs, private thumbnails or local blobs. Keep
// them in the browser and preserve natural dimensions for canvas coordinates.
const WorkspaceImage = forwardRef(function WorkspaceImage({ alt, ...props }, ref) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img ref={ref} alt={alt} loading="lazy" decoding="async" {...props} />
  );
});

export default WorkspaceImage;
