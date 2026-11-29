import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");

test("landing removes pre-launch waitlist and unverified testimonial content", () => {
  const landing = read("src/app/landing/page.js");
  const header = read("src/components/landing-header.js");

  assert.doesNotMatch(landing, /waitlist|WaitlistForm|Early buzz|before launch/i);
  assert.doesNotMatch(header, /waitlist|Reviews/i);
});

test("landing retains the floating card animation while clipping only the slideshow", () => {
  const styles = read("src/app/landing.module.css");

  assert.match(styles, /\.heroArt\{overflow:visible\}/);
  assert.match(styles, /\.landing-hero-slideshow\)\{position:absolute;inset:0;overflow:hidden;border-radius:28px\}/);
  assert.match(styles, /\.delivery\{position:absolute;left:-24px;bottom:46px;[\s\S]*?animation:float 5s ease-in-out infinite\}/);
  assert.match(styles, /\.discount\{position:absolute;right:-14px;top:30px;[\s\S]*?animation:float 6s ease-in-out infinite\}/);
});

test("landing and commerce footers use the same TikTok URL", () => {
  const landing = read("src/app/landing/page.js");
  const footer = read("src/components/footer.js");
  const socialLinks = read("src/lib/social-links.js");

  assert.match(socialLinks, /MEAL05_TIKTOK_URL\s*=\s*"https:\/\/www\.tiktok\.com\/@meal05_nigeria"/);
  assert.match(landing, /href=\{MEAL05_TIKTOK_URL\}/);
  assert.match(footer, /href=\{MEAL05_TIKTOK_URL\}/);
});
