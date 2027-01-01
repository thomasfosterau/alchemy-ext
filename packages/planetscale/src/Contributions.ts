import * as Contributions from "alchemy/Contributions";

// The CLI finds `@alchemy.run/planetscale`'s login only where that package is linked
// in the project, which pnpm doesn't do for a peer. The name differs from its
// own: the CLI warns about two contributions with one name.
export default Contributions.make({
  name: "planetscale-ext",
  auth: Contributions.lazy(
    () => import("@alchemy.run/planetscale/AuthProvider"),
    (module) => module.PlanetscaleAuth,
  ),
});
