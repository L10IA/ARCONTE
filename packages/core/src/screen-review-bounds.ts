export interface ReviewBounds { x: number; y: number; width: number; height: number }
/** Electron supplies both rectangles in DIP, including negative monitor origins. */
export function fitReviewBounds(bounds: ReviewBounds, workArea: ReviewBounds): ReviewBounds {
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  return { width, height, x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height)) };
}
