# Migration and operations

This guide describes an upstream BoardLab installation that is moving from a legacy board controller or from an earlier BoardLab release. Site addresses, credentials, board names, and slot mappings belong in the deployment environment and are intentionally absent from this document.

## Before migration

1. Export the current board inventory, module settings, and operation history.
2. Record the running release tag or commit and keep the previous build available for rollback.
3. Stop new work and wait for all leases, queues, scans, and long-running runs to finish.
4. Install the new build in a separate deployment directory. Keep the old service and state directory untouched until verification succeeds.

BoardLab owns leases, runs, history, target resolution, module lifecycle, and the generic UI host. Hardware-specific behaviour belongs in modules or module sources. Do not copy a legacy module directory into the new state directory. Install a compatible module from a registry, or use a local link during development.

## Compatibility table

| Area | Stable compatibility rule | Migration action |
| --- | --- | --- |
| BoardLab core | Stable releases use semantic version tags | Upgrade through the stable channel and keep the previous tag for rollback |
| Preview builds | Preview follows `main` and may change before a release | Test on a fake bench before promoting |
| Module manifest | Required `id`, `name`, `category`, `version`, `entry`, and `contracts` | Validate the manifest, then install through the module manager |
| Contract versions | A provider and caller must share a compatible major version | Publish a new major for breaking changes and retain the old major during migration |
| Module UI | `navTabs`, `consoleView`, fields, files, and actions are generic declarations | Use host context and `postMessage`, and never expect lease tokens in an iframe |
| Module packages | Registry entries identify an immutable download URL and SHA-256 | Regenerate the registry after publishing a package and verify the checksum |
| Credentials | Tokens and passwords are write-only | Re-enter credentials through the module settings flow when needed |

## Module registry onboarding

An upstream module package must contain a valid `manifest.json` at the archive root or in one directory below it. Publish a reproducible `.tgz`, calculate its SHA-256, and add one version entry to the registry document.

```json
{
  "schemaVersion": 1,
  "modules": [{
    "id": "example-tools",
    "name": "Example tools",
    "category": "tools",
    "contracts": ["lab.target@1"],
    "versions": [{
      "version": "1.0.0",
      "downloadUrl": "https://registry.example.invalid/packages/example-tools-1.0.0.tgz",
      "sha256": "<64 lowercase hexadecimal characters>"
    }]
  }]
}
```

The package manifest and registry entry must use the same module id, version, category, and contract declarations. Use an immutable URL for every published archive. BoardLab verifies SHA-256 before extraction and refuses an archive whose manifest id differs from the requested module.

## Rollback

Use the update handover wrapper and an immutable release tag or commit. Verify that the lab is idle before stopping the service, check out the previous ref, install the lockfile dependencies, rebuild, and start the service. Verify the UI, module list, target list, and `boards updates --check` before returning the lab to users.

Rollback does not remove state or rewrite history. If a state schema migration is irreversible, restore the database backup made before migration and record that action for the owner.

## Legacy feature mapping

Legacy board-controller integrations should become modules with generic contracts. Legacy frontend shells should be redesigned into the mainline React host and module iframe declarations. Vendor-specific market packages, private host adapters, and agent-host assumptions remain outside the core repository.
