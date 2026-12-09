import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "posthog",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.PostHogAuth,
  ),
});
