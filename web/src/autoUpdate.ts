// Home Screen web apps can stay on an old build when they resume from memory.
// Check for a new build when the app returns to the foreground, then reload.

function currentScriptUrl(): string {
  const script = document.querySelector<HTMLScriptElement>(
    'script[type="module"][src]',
  );
  return script?.src ?? "";
}

async function checkForUpdate(): Promise<void> {
  const current = currentScriptUrl();
  if (!current || !navigator.onLine) return;

  try {
    const url = new URL(window.location.href);
    url.searchParams.set("build-check", String(Date.now()));
    const response = await fetch(url.toString(), { cache: "no-store" });
    if (!response.ok) return;
    const html = await response.text();
    const match = html.match(
      /<script[^>]*type="module"[^>]*src="([^"]+)"/,
    );
    if (!match) return;
    const next = new URL(match[1], window.location.href).href;
    if (next === current) return;

    const reloadUrl = new URL(window.location.href);
    reloadUrl.searchParams.set("v", String(Date.now()));
    window.location.replace(reloadUrl.toString());
  } catch {
    // Offline or blocked: try again next time.
  }
}

let hiddenAt = 0;

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    return;
  }
  if (hiddenAt === 0 || Date.now() - hiddenAt > 15000) {
    void checkForUpdate();
  }
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) void checkForUpdate();
});
