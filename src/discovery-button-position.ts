import { z } from "zod";

export const buttonPositionGroup = "div,section,fieldset,main,ul,ol";
export const buttonPositionGroupId = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;
export const buttonPositionLabel = /^[\p{L}][\p{L}\p{N} '’-]{0,79}$/u;
export const buttonPositionLimit = 20;

export const savedButtonPosition = z.object({
  groupId: z.string().regex(buttonPositionGroupId),
  groupTag: z.enum(["div", "section", "fieldset", "main", "ul", "ol"]),
  label: z.string().regex(buttonPositionLabel).refine(value => value === value.trim() && !/ {2,}/.test(value)),
  position: z.number().int().min(1).max(buttonPositionLimit),
  count: z.number().int().min(2).max(buttonPositionLimit),
}).strict().refine(({ position, count }) => position <= count);

export type SavedButtonPosition = z.infer<typeof savedButtonPosition>;

export function buttonPositionDescription(value: SavedButtonPosition) {
  return `${value.label} · ${value.position} of ${value.count} in #${value.groupId}`;
}
