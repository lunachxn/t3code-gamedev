import { createFileRoute } from "@tanstack/react-router";

import { ForgeStudioPage } from "../gamedev/ForgeStudioPage";

export const Route = createFileRoute("/_chat/forge")({
  component: ForgeStudioPage,
});
