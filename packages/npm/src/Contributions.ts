import * as Contributions from "alchemy/Contributions";

export default Contributions.make({
  name: "npm",
  auth: Contributions.lazy(
    () => import("./AuthProvider.ts"),
    (module) => module.NpmAuth,
  ),
});
