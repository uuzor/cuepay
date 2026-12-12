import { CuefinanceApp } from "@/components/cuefinance-app";

/**
 * The extracted workspace app (state-routed screens inside CuefinanceApp),
 * mounted at /app so the landing page at / and the wizard at /wizard/* stay
 * separate routes. CuefinanceApp defaults to the workspace view.
 */
export default function WorkspacePage() {
  return <CuefinanceApp />;
}
