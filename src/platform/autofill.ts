import { Capacitor, registerPlugin } from "@capacitor/core";
import type { AutofillTarget } from "../core/autofill";

export type AutofillStatus = { supported: boolean; enabled: boolean };
export type AutofillBridge = {
  launch(): Promise<{ auth: boolean; target?: AutofillTarget }>;
  status(): Promise<AutofillStatus>;
  enable(): Promise<void>;
  selectTarget(): Promise<AutofillTarget | Record<string, never>>;
  readSnapshot(): Promise<{ text: string }>;
  complete(o: { username: string; password: string }): Promise<void>;
  cancel(): Promise<void>;
};

const bridge = registerPlugin<AutofillBridge>("PandoraAutofill");

export function availableAutofill() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android" &&
    Capacitor.isPluginAvailable("PandoraAutofill") ? bridge : null;
}

/** Run before desktop/mobile startup. The authentication activity must never start the main vault. */
export async function autofillLaunch() {
  const native = availableAutofill();
  if (!native) return null;
  const launch = await native.launch();
  if (!launch.auth) return null;
  if (!launch.target) throw new Error("Запрос автозаполнения завершён");
  return { native, target: launch.target };
}
