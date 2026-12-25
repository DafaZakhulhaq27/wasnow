import { PNG } from "pngjs";
import type { Browser } from "playwright-core";
import type { Region } from "./diff.ts";
import { SCALE } from "./shoot.ts";

/** Widest pair that is still readable side by side in a pull request. */
const MAX_SIDE_BY_SIDE = 1100;

export function crop(image: PNG, region: Region): PNG {
  const out = new PNG({ width: region.width, height: region.height });
  PNG.bitblt(image, out, region.x, region.y, region.width, region.height, 0, 0);
  return out;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export interface Side {
  image: PNG | null;
  /** Shown instead of the image when there is none. */
  note?: string;
}

/** Put both crops in one labelled image. The background is transparent, for light and dark GitHub. */
export async function compose(browser: Browser, before: Side, after: Side, caption: string): Promise<Buffer> {
  const width = Math.max(before.image?.width ?? 0, after.image?.width ?? 0) / SCALE;
  const height = Math.max(before.image?.height ?? 0, after.image?.height ?? 0) / SCALE;
  const sideBySide = width * 2 <= MAX_SIDE_BY_SIDE || height > width;

  const figure = (name: string, side: Side) => {
    const body = side.image
      ? `<img width="${side.image.width / SCALE}" src="data:image/png;base64,${PNG.sync.write(side.image).toString("base64")}">`
      : `<p style="width:${Math.min(width, 360)}px">${escapeHtml(side.note ?? "")}</p>`;
    return `<figure class="${name.toLowerCase()}"><figcaption>${name}</figcaption><div>${body}</div></figure>`;
  };

  const page = await browser.newPage({
    viewport: { width: Math.ceil(sideBySide ? width * 2 : width) + 100, height: 600 },
    deviceScaleFactor: SCALE,
  });
  try {
    await page.setContent(`<!doctype html><style>
      body { margin: 0; font: 500 13px/1.4 system-ui, sans-serif; }
      main { display: inline-block; padding: 4px; }
      section { display: flex; gap: 20px; align-items: flex-start; flex-direction: ${sideBySide ? "row" : "column"}; }
      figure { margin: 0; }
      figcaption { display: inline-block; margin-bottom: 8px; padding: 3px 10px; border-radius: 99px; color: #fff; font-weight: 600; }
      .before figcaption { background: #6e7781; }
      .after figcaption { background: #1f883d; }
      figure div { border: 1px solid #8b949e80; border-radius: 8px; overflow: hidden; }
      img { display: block; }
      p { margin: 0; padding: 32px 24px; box-sizing: border-box; color: #6e7781; }
      footer { margin-top: 10px; color: #768390; }
    </style><main><section>${figure("Before", before)}${figure("After", after)}</section><footer>${escapeHtml(caption)}</footer></main>`);
    await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
    return await page.locator("main").screenshot({ omitBackground: true });
  } finally {
    await page.close();
  }
}
