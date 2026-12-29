// Which screens are shown. Each function stands alone: the page runs these very ones, written into it as they are.
export type Entry = { on: string[]; find: string; lacks: boolean };
/** Without accents or capitals: "cafe" finds "Café". */
export const plain = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** `words`: already plain. A screen stays when a ticked platform has it and each word is in its name or its category; `holes`: only those some platform lacks. */
export const keeps = (one: Entry, ticked: string[], words: string[], holes: boolean): boolean => (!holes || one.lacks) && one.on.some((p) => ticked.includes(p)) && words.every((w) => one.find.includes(w));
