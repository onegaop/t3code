import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PanelLayoutControls } from "./PanelLayoutControls";

function Workspace({ show = true }: { show?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PanelLayoutControls
        showThreadPanelControl={show}
        threadPanelOpen={open}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        onToggleThreadPanel={() => setOpen((value) => !value)}
      />
      {open ? <p>Thread details contents</p> : null}
    </>
  );
}

describe("PanelLayoutControls thread details toggle", () => {
  it("toggles the inline view and exposes its open state", async () => {
    await using screen = await render(<Workspace />);
    const toggle = screen.getByRole("button", { name: "Toggle thread details panel" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Thread details contents")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(toggle).toHaveFocus();
  });

  it("does not show the thread details control when the workspace hides it", async () => {
    await using screen = await render(<Workspace show={false} />);
    await expect
      .element(screen.getByRole("button", { name: "Toggle thread details panel" }))
      .not.toBeInTheDocument();
  });
});
