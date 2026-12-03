/**
 * Native platform detection without a build-time dependency on Capacitor.
 *
 * A Capacitor native build injects a bridge object into the webview, so the very
 * same web bundle can tell whether it is running inside the iOS or Android app.
 * On the web there is no bridge, and nothing here reports itself as native.
 */
export function getNativePlatform() {
  if (typeof window === 'undefined') return null;

  const bridge = window.Capacitor;
  if (!bridge || typeof bridge !== 'object') return null;

  const platform = typeof bridge.getPlatform === 'function' ? bridge.getPlatform() : null;
  const native = typeof bridge.isNativePlatform === 'function'
    ? bridge.isNativePlatform()
    : platform === 'ios' || platform === 'android';

  return native && (platform === 'ios' || platform === 'android') ? platform : null;
}

export const isNativePlatform = () => getNativePlatform() !== null;