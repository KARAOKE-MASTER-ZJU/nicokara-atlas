import { bilibiliPlaybackTarget } from "../../domain/catalog/playback.ts";

export function openResource(event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const link = event.currentTarget;
  if (!(link instanceof HTMLAnchorElement)) return;
  const agent = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const target = bilibiliPlaybackTarget(
    link.href,
    agent.userAgent,
    agent.maxTouchPoints,
    agent.userAgentData?.platform,
  );
  if (!target) return;
  if (target.intent) {
    event.preventDefault();
    window.location.assign(target.app);
  } else {
    // Direct user-initiated navigation also works when a browser blocks scripted app launches.
    link.href = target.app;
    link.target = "_self";
    setTimeout(() => {
      link.href = target.web;
      link.target = "_blank";
    }, 0);
  }
}

export async function copyResourceText(value: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall back for insecure contexts and denied clipboard permissions.
  }
  const active = document.activeElement;
  const input = document.createElement("textarea");
  input.value = value;
  input.readOnly = true;
  input.style.cssText = "position:fixed;opacity:0;pointer-events:none";
  document.body.append(input);
  input.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    input.remove();
    if (active instanceof HTMLElement) active.focus({ preventScroll: true });
  }
}
