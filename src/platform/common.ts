const DEVICE_KEY = "pandora.deviceId.v2";

export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    // Reuse the 0.x sync device id so merge history stays readable.
    id = localStorage.getItem("pandora.syncDeviceId.v1") || crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export const noop = () => () => undefined;
