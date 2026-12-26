import { chromium, type Browser } from "playwright-core";
import { UserError } from "./errors.ts";

export interface ShotOptions {
  viewport: { width: number; height: number };
  dark: boolean;
  /** Selectors to click, in order, before the screenshot. */
  click: string[];
  /** Selector that must be visible before the screenshot. */
  wait?: string;
  /** Selectors of elements to leave out of the screenshot. */
  hide: string[];
  /** Clock shown to the page, the same for both sides. */
  now: number;
}

export interface Shot {
  png: Buffer;
  status: number;
}

export const SCALE = 2;

/** Taller pages than this do not fit in one screenshot at double resolution. */
const MAX_HEIGHT = 8000;

/** Badges that dev servers draw on top of the page. */
const DEV_BADGES = "#devtools-indicator { display: none !important }";

/**
 * Set on every element to hide. An attribute, because the page can replace a style or a class
 * of the element at any time. Hidden elements keep their space, so the layout stays real.
 */
const HIDDEN = "data-wasnow-hidden";
const HIDDEN_STYLE = `[${HIDDEN}] { opacity: 0 !important; transition: none !important }`;

/** Use a browser that is already installed, so there is nothing to download. */
export async function launchBrowser(): Promise<Browser> {
  for (const channel of ["chrome", "msedge", "chromium"]) {
    // Ctrl+C is handled in cli.ts, which has more to stop than the browser.
    const browser = await chromium
      .launch({ channel, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
      .catch(() => null);
    if (browser) return browser;
  }
  throw new UserError("Chrome or Edge is needed to take the screenshots, and neither was found.");
}

export async function shoot(browser: Browser, url: string, options: ShotOptions): Promise<Shot> {
  const context = await browser.newContext({
    viewport: options.viewport,
    deviceScaleFactor: SCALE,
    colorScheme: options.dark ? "dark" : "light",
    reducedMotion: "reduce",
    ignoreHTTPSErrors: true,
  });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(options.now);
    const response = await page.goto(url, { waitUntil: "load", timeout: 90_000 });
    const settle = () => page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    await settle();

    for (const selector of options.click) {
      await page.locator(selector).first().click({ timeout: 10_000 }).catch(() => {
        throw new UserError(`Could not click "${selector}" on ${url}`);
      });
      await settle();
    }
    if (options.wait) {
      await page.locator(options.wait).first().waitFor({ timeout: 15_000 }).catch(() => {
        throw new UserError(`"${options.wait}" never appeared on ${url}`);
      });
    }

    // Scroll through once, so images and sections that load on scroll are there.
    await page.evaluate(async (max) => {
      const start = window.scrollY;
      const end = Math.min(document.documentElement.scrollHeight, max);
      for (let y = 0; y < end; y += window.innerHeight) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      window.scrollTo(0, start);
      await document.fonts.ready;
    }, MAX_HEIGHT);
    await settle();

    // Clipped to the viewport width, so a page that overflows sideways keeps the same size.
    const capture = async () => {
      // Every time, because the page may have added elements since the last one.
      for (const selector of options.hide) {
        await page
          .locator(selector)
          .evaluateAll((elements, name) => elements.forEach((element) => element.setAttribute(name, "")), HIDDEN)
          .catch(() => {
            throw new UserError(`Could not hide "${selector}" on ${url}`);
          });
      }
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      return page.screenshot({
        fullPage: true,
        clip: { x: 0, y: 0, width: options.viewport.width, height: Math.min(Math.max(height, options.viewport.height), MAX_HEIGHT) },
        animations: "disabled",
        style: `${DEV_BADGES}\n${HIDDEN_STYLE}`,
      });
    };
    // Wait until two screenshots in a row are the same.
    let png = await capture();
    for (let attempt = 0; attempt < 8; attempt++) {
      await page.waitForTimeout(200);
      const next = await capture();
      const stable = next.equals(png);
      png = next;
      if (stable) break;
    }
    return { png, status: response?.status() ?? 200 };
  } finally {
    await context.close();
  }
}
