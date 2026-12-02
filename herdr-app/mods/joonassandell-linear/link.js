// Cmd-clicked linear.app links in terminals open in the Linear desktop app, not the browser.
import { exec } from "herdr";

export async function handleLink({ link }) {
  if (link.kind !== "url" || !/^https:\/\/linear\.app\//.test(link.url)) return "pass";
  const r = await exec("/usr/bin/open", ["-a", "Linear", link.url]).catch(() => null);
  return r?.code === 0 ? "handled" : "pass";
}
