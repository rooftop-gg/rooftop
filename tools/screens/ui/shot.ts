// One picture, with its real size said in advance: nothing moves on the page when it arrives.
import { shotSize } from "../rooftop-plan";

export const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export const shot = (folder: string, id: string, alt: string): string => {
  const [width, height] = shotSize(folder, id);
  return `<button type="button" class="shot"><img src="/shots/${folder}/${id}.webp" alt="${esc(alt)}" width="${width}" height="${height}" loading="lazy" draggable="false"></button>`;
};
