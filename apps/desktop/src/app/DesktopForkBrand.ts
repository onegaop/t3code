declare const __T3CODE_DESKTOP_FORK_BRAND__: {
  readonly name: string;
  readonly storageName: string;
} | null;

export const desktopForkBrand =
  typeof __T3CODE_DESKTOP_FORK_BRAND__ === "undefined" ? null : __T3CODE_DESKTOP_FORK_BRAND__;
