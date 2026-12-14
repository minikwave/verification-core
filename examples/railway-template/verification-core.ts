import { defineRailway, github, project, service } from "railway/iac";

// Opt in from a dedicated, empty environment. Do not take ownership of other services.
export const partial = "verification-core-replay";

export default defineRailway((ctx) => {
  const replay = service("verification-core", {
    source: github("minikwave/verification-core", { branch: "main", checkSuites: false }),
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile.railway" },
    replicas: 1,
    deploy: { restartPolicyType: "NEVER" },
  });

  return project(ctx.projectName, {
    variables: { managed: false },
    resources: [replay],
  });
});
