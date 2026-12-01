import type {
  DesktopPreviewColorScheme,
  PreviewViewportSetting,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useShallow } from "zustand/react/shallow";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { previewBridge } from "~/components/preview/previewBridge";
import {
  preventThumbButtonFocus,
  takeThumbButtonNavigation,
} from "~/components/preview/thumbButtons";
import { usePreviewBridge } from "~/components/preview/usePreviewBridge";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { useViewportSize } from "~/hooks/useViewportSize";
import { cn, isMacPlatform } from "~/lib/utils";

import { registerBrowserPageZoomReset } from "./browserPageZoom";
import {
  browserSurfaceElementId,
  resolveBrowserSurfacePanelRect,
  syncBrowserSurfaceWrapper,
