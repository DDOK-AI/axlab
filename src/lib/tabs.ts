export const TABS = ["learn", "quiz", "files", "chat", "seats", "settings"] as const;
export type Tab = (typeof TABS)[number];

export function isTab(v: string): v is Tab {
  return (TABS as readonly string[]).includes(v);
}
