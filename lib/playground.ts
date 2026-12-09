// The playground's components: one entry per showcase page. Shared by the
// home page's Playground section and each page's social preview image.
// A `hidden` entry is left out of the home list; its page and preview stay
// reachable by URL.
export const playgroundItems = [
  {
    id: "buttons",
    hidden: true,
    name: "Buttons",
    meta: "Tactile button set",
    href: "/playground/buttons",
  },
  {
    id: "container-morph",
    name: "Container Morph",
    meta: "Morphing payment flow",
    href: "/playground/container-morph",
  },
  {
    id: "dropdown",
    name: "Dropdown",
    meta: "Animated select",
    href: "/playground/dropdown",
  },
  {
    id: "grid-paint",
    name: "Grid Paint",
    meta: "Tiled paint frame",
    href: "/playground/grid-paint",
  },
  {
    id: "multistate-button",
    hidden: true,
    name: "Multistate Button",
    meta: "Stateful action button",
    href: "/playground/multistate-button",
  },
  {
    id: "poster-studio",
    name: "Poster Studio",
    meta: "WebGL poster maker",
    href: "/playground/poster-studio",
  },
  {
    id: "slider",
    name: "Slider",
    meta: "Magnetic range control",
    href: "/playground/slider",
  },
] as const;

export type PlaygroundId = (typeof playgroundItems)[number]["id"];
