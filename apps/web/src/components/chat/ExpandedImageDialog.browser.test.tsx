import { lazy, Suspense, useState } from "react";
import type { SnapShotSource } from "@t3tools/contracts";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import { PortalContainerContext } from "../ui/portal-container";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import { ZoomableImage } from "./ZoomableImage";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const snapShotSource: SnapShotSource = {
  kind: "snap-shot",
  capturedAt: "2026-01-01T00:00:00.000Z",
  appName: "Finder",
  windowTitle: "Downloads",
};

const D2_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1174 920"><rect width="1174" height="920"/></svg>';

function ImagePreviewOpener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open preview
      </button>
      {open && (
        <ExpandedImageDialog
          preview={{ images: [{ src: PIXEL, name: "shot.png", source: snapShotSource }], index: 0 }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

describe("ExpandedImageDialog", () => {
  it.each([
    { opener: "mouse", focusVisible: false },
    { opener: "keyboard", focusVisible: true },
  ])("returns $opener focus to the opener on close", async (c) => {
    await using screen = await render(<ImagePreviewOpener />, {
      // The opener renders no links and reads no route.
      router: false,
    });
    const opener = screen.getByRole("button", { name: "Open preview" });
    if (c.opener === "mouse") {
      await userEvent.click(opener);
    } else {
      await userEvent.keyboard("{Tab}");
      await userEvent.keyboard("{Enter}");
    }
    await expect.element(page.getByRole("button", { name: "Close image preview" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(opener).toHaveFocus();
    expect(opener.element().matches(":focus-visible")).toBe(c.focusVisible);
  });

  it.each(["/work/pipeline.svg", "/work/diagram#v2.svg", "/work/diagram?v2.svg"])(
    "fits a markdown SVG without intrinsic size to the viewer: %s",
    async (path) => {
      const src = URL.createObjectURL(new Blob([D2_SVG], { type: "image/svg+xml" }));
      using _src = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
      await using screen = await render(
        <ExpandedImageDialog
          preview={{
            images: [
              {
                src,
                name: "Pipeline",
                actionsSource: {
                  kind: "image",
                  name: "Pipeline",
                  src,
                  reference: { kind: "file", path },
                },
              },
            ],
            index: 0,
          }}
          onClose={vi.fn()}
        />,
        // The dialog renders no links and reads no route.
        { router: false },
      );

      const viewer = screen.getByRole("region", { name: "Pipeline, zoomable image" });
      const availableWidth = window.innerWidth * 0.92 - (window.innerWidth >= 640 ? 96 : 0);
      await vi.waitFor(() =>
        expect(viewer.element().getBoundingClientRect().width).toBeCloseTo(availableWidth, 0),
      );
    },
  );

  it("Escape closes a popup opened inside the dialog before the dialog", async () => {
    const onClose = vi.fn();
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: PIXEL, name: "shot.png", source: snapShotSource }], index: 0 }}
        onClose={onClose}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "No accessibility data" }));
    await expect.element(screen.getByText("Accessibility data")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("Accessibility data")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Focus returns to the popup's trigger and opens its tooltip; leave it for a plain control.
    (screen.getByRole("button", { name: "Close image preview" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("scrolling pans the image while Ctrl+wheel zooms around the pointer", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1200;
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: canvas.toDataURL(), name: "large.png" }], index: 0 }}
        onClose={() => {}}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );
    const viewportLocator = screen.getByRole("region", { name: "large.png, zoomable image" });
    const viewport = viewportLocator.element() as HTMLElement;
    const image = screen.getByRole("img", { name: "large.png" }).element() as HTMLElement;
    await vi.waitFor(() => expect(image.style.width).not.toBe(""));
    await vi.waitFor(() => {
      const dialog = image.closest('[role="dialog"]')!;
      expect(dialog.getAnimations().some((animation) => animation.playState === "running")).toBe(
        false,
      );
    });
    const fitWidth = image.getBoundingClientRect().width;
    const wheels: { ctrlKey: boolean; canceled: boolean }[] = [];
    const recordWheel = (event: WheelEvent) =>
      wheels.push({ ctrlKey: event.ctrlKey, canceled: event.defaultPrevented });
    document.addEventListener("wheel", recordWheel);
    using _wheelListener = {
      [Symbol.dispose]: () => document.removeEventListener("wheel", recordWheel),
    };
    // Wheels land on the viewport's center; this is the image fraction under it.
    const pointerFraction = () => {
      const viewportBounds = viewport.getBoundingClientRect();
      const imageBounds = image.getBoundingClientRect();
      return {
        x: (viewportBounds.left + viewportBounds.width / 2 - imageBounds.left) / imageBounds.width,
        y: (viewportBounds.top + viewportBounds.height / 2 - imageBounds.top) / imageBounds.height,
      };
    };
    const ctrlWheel = async (deltaY: number) => {
      await userEvent.keyboard("{Control>}");
      await userEvent.wheel(viewportLocator, { delta: { y: deltaY } });
      await userEvent.keyboard("{/Control}");
    };

    await userEvent.wheel(viewportLocator, { delta: { y: 120 } });
    expect(wheels.at(-1)).toEqual({ ctrlKey: false, canceled: false });
    expect(image.getBoundingClientRect().width).toBe(fitWidth);

    await ctrlWheel(-100);
    expect(wheels.at(-1)).toEqual({ ctrlKey: true, canceled: true });
    const zoomedWidth = image.getBoundingClientRect().width;
    expect(zoomedWidth).toBeCloseTo(fitWidth * Math.E, 0);

    const pan = async (delta: { x: number; y: number }) => {
      const { scrollLeft, scrollTop } = viewport;
      await userEvent.wheel(viewportLocator, { delta });
      await vi.waitFor(() => {
        expect(Math.sign(viewport.scrollLeft - scrollLeft)).toBe(Math.sign(delta.x));
        expect(Math.sign(viewport.scrollTop - scrollTop)).toBe(Math.sign(delta.y));
      });
    };
    await pan({ x: 60, y: 0 });
    await pan({ x: 0, y: 60 });
    await pan({ x: -40, y: -40 });
    expect(wheels.filter((wheel) => !wheel.ctrlKey).every((wheel) => !wheel.canceled)).toBe(true);
    expect(image.getBoundingClientRect().width).toBe(zoomedWidth);

    const anchor = pointerFraction();
    await ctrlWheel(-50);
    expect(image.getBoundingClientRect().width).toBeGreaterThan(zoomedWidth);
    expect(pointerFraction().x).toBeCloseTo(anchor.x, 2);
    expect(pointerFraction().y).toBeCloseTo(anchor.y, 2);
  });

  it("draws in place: the image, its caption and the controls stay put", async () => {
    const file = new File([await (await fetch(PIXEL)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async () => null);
    const onClose = vi.fn();
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            {
              src: PIXEL,
              name: "shot.png",
              mimeType: "image/png",
              edit: { file, name: "shot.png", mimeType: "image/png", save },
            },
            { src: PIXEL, name: "other.png" },
          ],
          index: 0,
        }}
        onClose={onClose}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );
    const image = screen.getByRole("img", { name: "shot.png", exact: true });
    const caption = screen.getByText("shot.png (1/2)");
    await expect.element(image).toBeVisible();
    const rects = () =>
      [image, caption].map((locator) => locator.element().getBoundingClientRect().toJSON());
    // The redesign's dialog scales in; measure once it has settled.
    await Promise.all(document.getAnimations().map((animation) => animation.finished));
    const before = rects();

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    await expect.element(screen.getByRole("button", { name: "Done" })).toHaveFocus();
    expect(image.element().getBoundingClientRect().toJSON()).toEqual(before[0]);
    // The drawing tools take the toolbar's place: one toolbar, Back stays.
    await expect.element(caption).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Draw on image" }))
      .not.toBeInTheDocument();
    expect(document.querySelectorAll("[role=toolbar]")).toHaveLength(1);
    // The redesign moves between media with its thumbnail strip.
    await expect.element(screen.getByRole("option", { name: "other.png (2/2)" })).toBeEnabled();

    // The close button cancels the drawing and keeps the preview open.
    await userEvent.click(screen.getByRole("button", { name: "Cancel drawing" }));
    await expect.element(screen.getByRole("button", { name: "Done" })).not.toBeInTheDocument();
    expect(rects()).toEqual(before);
    expect(onClose).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("cancels unfinished images when advancing and closing the gallery", async () => {
    const session = cdp();
    // Await the CDP events themselves: on a busy runner they arrive later than waitFor's 1s.
    const pausedRequests = [
      Promise.withResolvers<string | undefined>(),
      Promise.withResolvers<string | undefined>(),
    ];
    let pausedCount = 0;
    const paused = (event: { networkId?: string }) => {
      pausedRequests[pausedCount++]?.resolve(event.networkId);
    };
    const cancellations = new Map<string, PromiseWithResolvers<void>>();
    const cancellation = (requestId: string) => {
      const pending = cancellations.get(requestId) ?? Promise.withResolvers<void>();
      cancellations.set(requestId, pending);
      return pending;
    };
    const failed = (event: { requestId: string; canceled?: boolean }) => {
      if (event.canceled) cancellation(event.requestId).resolve();
    };
    session.on("Fetch.requestPaused", paused);
    session.on("Network.loadingFailed", failed);
    await session.send("Network.enable");
    try {
      await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/gallery-pending-*.png" }] });
      const first = { src: "/gallery-pending-one.png", name: "one.png" };
      const images = [first, { src: "/gallery-pending-two.png", name: "two.png" }];
      // A discarded render must not keep the first slide's request alive.
      const Pending = lazy(() => Promise.withResolvers<never>().promise);
      await using screen = await render(
        <Suspense fallback={null}>
          <ZoomableImage {...first} onError={vi.fn()} />
          <Pending />
        </Suspense>,
        // The gallery handles slide navigation without reading or changing the route.
        { router: false },
      );
      await screen.rerender(
        <ExpandedImageDialog preview={{ images, index: 0 }} onClose={vi.fn()} />,
      );
      const firstRequest = await pausedRequests[0]!.promise;
      expect(firstRequest).toBeDefined();
      expect(pausedCount).toBe(1);
      await userEvent.click(page.getByRole("option", { name: "two.png (2/2)" }));
      await cancellation(firstRequest!).promise;
      const secondRequest = await pausedRequests[1]!.promise;
      expect(secondRequest).toBeDefined();
      await screen.unmount();
      await cancellation(secondRequest!).promise;
      expect(pausedCount).toBe(2);
    } finally {
      session.off("Fetch.requestPaused", paused);
      session.off("Network.loadingFailed", failed);
      await session.send("Fetch.disable");
      await session.send("Network.disable");
    }
  });

  it("disables Draw on image when the image fails to load", async () => {
    const file = new File(["not an image"], "shot.png", { type: "image/png" });
    const edit = { file, name: "shot.png", mimeType: "image/png", save: vi.fn() };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            { src: "data:image/png;base64,AAAA", name: "shot.png", mimeType: "image/png", edit },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      { router: false },
    );

    await expect.element(screen.getByText(/could not be loaded|Image unavailable/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Draw on image" })).toBeDisabled();
  });

  it("Enter saves after using the canvas following a toolbar click", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src, name: "shot.png", mimeType: "image/png", edit }], index: 0 }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => overlay.element().querySelectorAll(":scope > path").length;
    const drawStroke = async (yOffset: number) => {
      const before = strokeCount();
      const box = overlay.element().getBoundingClientRect();
      await mouse("mousePressed", box.left + 10, box.top + yOffset);
      await mouse("mouseMoved", box.left + 40, box.top + yOffset);
      await mouse("mouseReleased", box.left + 40, box.top + yOffset);
      await vi.waitFor(() => expect(strokeCount()).toBe(before + 1));
    };
    const erase = screen.getByRole("button", { name: "Erase a stroke (E)" });
    const done = screen.getByRole("button", { name: "Done" });

    for (const yOffset of [12, 36]) await drawStroke(yOffset);

    await userEvent.click(erase);
    await expect.element(erase).toHaveFocus();
    const box = overlay.element().getBoundingClientRect();
    await mouse("mousePressed", box.left + 25, box.top + 36);
    await mouse("mouseReleased", box.left + 25, box.top + 36);
    await vi.waitFor(() => expect(strokeCount()).toBe(1));
    await expect.element(done).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await expect.element(done).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Draw on image" })).toHaveFocus();
  });

  it("picking a color swatch while typing a text label recolors the preview and saved image", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 240;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Expected a 2d canvas context");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    let savedFile: File | null = null;
    const save = vi.fn(async (saved: File) => {
      savedFile = saved;
      return { src, file: saved };
    });
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            {
              src,
              name: "shot.png",
              mimeType: "image/png",
              edit: { file, name: "shot.png", mimeType: "image/png", save },
            },
          ],
          index: 0,
        }}
        onClose={vi.fn()}
      />,
      // The dialog renders no links and reads no route.
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a text label (T)" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.png" });
    await expect.element(overlay).toBeVisible();
    const box = overlay.element().getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: frame.left + box.left + 80,
      y: frame.top + box.top + 80,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });

    const input = screen.getByRole("textbox", { name: "Text label" });
    await userEvent.type(input, "Bug");
    await userEvent.click(screen.getByRole("radio", { name: "Red" }));
    await userEvent.type(input, " here");
    await vi.waitFor(() => {
      const label = overlay.element().querySelector("text");
      expect(label?.textContent).toBe("Bug here");
      expect(label?.getAttribute("fill")).toBe("#ef4444");
      expect(label?.getAttribute("stroke")).toBe("rgba(0,0,0,0.6)");
    });

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    if (!savedFile) throw new Error("Expected flattened image file");

    const bitmap = await createImageBitmap(savedFile);
    using _bitmap = { [Symbol.dispose]: () => bitmap.close() };
    const decoded = document.createElement("canvas");
    decoded.width = bitmap.width;
    decoded.height = bitmap.height;
    const decodedContext = decoded.getContext("2d");
    if (!decodedContext) throw new Error("Expected a 2d canvas context");
    decodedContext.drawImage(bitmap, 0, 0);
    const { data } = decodedContext.getImageData(0, 0, decoded.width, decoded.height);
    let redPixels = 0;
    let bluePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index]!;
      const g = data[index + 1]!;
      const b = data[index + 2]!;
      if (r > 180 && g < 120 && b < 120) redPixels += 1;
      else if (b > 150 && r < 120) bluePixels += 1;
    }
    expect(redPixels).toBeGreaterThan(0);
    expect(bluePixels).toBe(0);
  });

  it("handles image annotation keyboard shortcuts in a thread pop-out", async () => {
    const popoutWindow = window.open("about:blank", "", "popup,width=640,height=480");
    if (popoutWindow === null) throw new Error("expected pop-out window to open");
    using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.png", { type: "image/png" });
    const save = vi.fn(async (saved: File) => ({ src, file: saved }));
    const edit = { file, name: "shot.png", mimeType: "image/png", save };

    await using _screen = await render(
      createPortal(
        <OwnerWindowContext value={popoutWindow}>
          <PortalContainerContext value={popoutWindow.document.body}>
            <ExpandedImageDialog
              preview={{
                images: [{ src, name: "shot.png", mimeType: "image/png", edit }],
                index: 0,
              }}
              onClose={vi.fn()}
            />
          </PortalContainerContext>
        </OwnerWindowContext>,
        popoutWindow.document.body,
      ),
      // The dialog renders no links and reads no route.
      { router: false },
    );

    const drawButton = await vi.waitFor(() => {
      const button = popoutWindow.document.querySelector<HTMLButtonElement>(
        'button[aria-label="Draw on image"]:not(:disabled)',
      );
      if (button === null) throw new Error("waiting for enabled Draw on image button");
      return button;
    });
    await act(async () => {
      drawButton.click();
    });

    const overlay = await vi.waitFor(() => {
      const svg = popoutWindow.document.querySelector<SVGSVGElement>(
        'svg[aria-label="Draw on shot.png"]',
      );
      if (svg === null) throw new Error("waiting for annotation overlay");
      return svg;
    });

    const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
    const PopoutPointerEvent = (popoutWindow as typeof window).PointerEvent;
    const press = (key: string, init: KeyboardEventInit = {}) =>
      act(async () => {
        (popoutWindow.document.activeElement ?? popoutWindow.document.body).dispatchEvent(
          new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
        );
      });

    // Tool shortcut `t` switches to Text tool in the pop-out.
    const textTool = popoutWindow.document.querySelector<HTMLButtonElement>(
      'button[aria-label="Add a text label (T)"]',
    );
    if (textTool === null) throw new Error("expected Text tool button");
    expect(textTool.getAttribute("aria-pressed")).toBe("false");
    await press("t");
    expect(textTool.getAttribute("aria-pressed")).toBe("true");

    // Clicking the canvas opens the text label input; Escape cancels only the label.
    const box = overlay.getBoundingClientRect();
    await act(async () => {
      overlay.dispatchEvent(
        new PopoutPointerEvent("pointerdown", {
          button: 0,
          buttons: 1,
          pointerId: 1,
          clientX: box.left + 40,
          clientY: box.top + 40,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const labelInput = popoutWindow.document.querySelector<HTMLInputElement>(
      'input[aria-label="Text label"]',
    );
    if (labelInput === null) throw new Error("expected text label input");
    await press("Escape");
    expect(popoutWindow.document.querySelector('input[aria-label="Text label"]')).toBeNull();
    expect(
      popoutWindow.document.querySelector('svg[aria-label="Draw on shot.png"]'),
    ).not.toBeNull();

    // Committing a text label and pressing Mod+Z undoes it in the pop-out.
    const setInputValue = Object.getOwnPropertyDescriptor(
      (popoutWindow as typeof window).HTMLInputElement.prototype,
      "value",
    )?.set;
    if (!setInputValue) throw new Error("expected pop-out HTMLInputElement value setter");
    const PopoutEvent = (popoutWindow as typeof window).Event;
    await act(async () => {
      overlay.dispatchEvent(
        new PopoutPointerEvent("pointerdown", {
          button: 0,
          buttons: 1,
          pointerId: 2,
          clientX: box.left + 40,
          clientY: box.top + 40,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const secondInput = popoutWindow.document.querySelector<HTMLInputElement>(
      'input[aria-label="Text label"]',
    );
    if (secondInput === null) throw new Error("expected second text label input");
    await act(async () => {
      setInputValue.call(secondInput, "Note");
      secondInput.dispatchEvent(new PopoutEvent("input", { bubbles: true }));
    });
    await press("Enter");
    expect(overlay.querySelector("text")?.textContent).toBe("Note");

    const modKey = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    await press("z", modKey);
    expect(overlay.querySelector("text")).toBeNull();
  });
});
