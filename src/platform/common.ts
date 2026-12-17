const DEVICE_KEY = "pandora.deviceId.v2";
const validId = (id: string | null): id is string => !!id && /^[a-f0-9-]{32,36}$/i.test(id);
let transientId: string | undefined;

/** This random merge tiebreaker never authorises a request. Missing browser
 * preferences must not prevent writing a verified native vault file. */
export function deviceId(): string {
  if (transientId) return transientId;
  try {
    const saved = localStorage.getItem(DEVICE_KEY);
    if (validId(saved)) return saved;
    const old = localStorage.getItem("pandora.syncDeviceId.v1");
    const id = validId(old) ? old : crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    transientId = crypto.randomUUID();
    return transientId;
  }
}

export const noop = () => () => undefined;
