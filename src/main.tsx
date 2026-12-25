import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import Landing from "./pages/Landing.tsx";
import "./vite-env.d.ts";

// React's delete step calls parent.removeChild(child) and throws NotFoundError
// when the node has already left that parent — browser translation tools and
// extensions move nodes in the tree, and a subtree torn down mid-update can do
// the same. React treats that as fatal and unmounts the root, so the page goes
// blank. Removal is idempotent by intent, so report success when it is already
// gone; genuine removals and invalid arguments behave exactly as before.
const nativeRemoveChild = Node.prototype.removeChild;
Node.prototype.removeChild = function removeChild<T extends Node>(
  this: Node,
  child: T,
): T {
  if (child.parentNode !== this) return child;
  return nativeRemoveChild.call(this, child) as T;
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Landing />
  </StrictMode>,
);
