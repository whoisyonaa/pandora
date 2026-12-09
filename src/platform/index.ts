import { Capacitor } from "@capacitor/core";
import { androidPlatform } from "./android";
import { electronPlatform } from "./electron";
import type { Platform } from "./types";
import { webPlatform } from "./web";

let current: Platform | null = null;

export async function initPlatform(): Promise<Platform | null> {
  if (current) return current;
  if (window.pandora) current = electronPlatform(window.pandora);
  else if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") current = await androidPlatform();
  else if (import.meta.env.DEV || import.meta.env.MODE === "test") current = webPlatform();
  else return null;
  document.documentElement.dataset.platform = current.kind;
  return current;
}

export function platform(): Platform {
  if (!current) throw new Error("Platform is not initialised");
  return current;
}

/** Tests only. */
export function setPlatform(p: Platform) {
  current = p;
}

export { deviceId } from "./common";
export type { Platform } from "./types";
