## Migrating to balena CLI v26

balena CLI v26 changes how `balena push` handles compose files, and applies
stricter compose file validation to `balena push`, `balena build` and
`balena deploy`.

---

### `balena push` resolves the compose file before upload

The compose file is now resolved on your machine before upload:

* Variables are interpolated from your shell environment and the project's `.env` file. Variables set in your shell take precedence over `.env`. `.env` is only used to fill in `${VAR}` references and valueless `environment` entries in the compose file. Its variables are not added to a service's environment by themselves; use `environment` or `env_file` for that.
* Secondary file fields such as `env_file`, `label_file`, `include` and `extends.file` are folded into a single self-contained compose file. Only that resolved file is uploaded in place of your own `docker-compose.yml`, and the release is created from it.
* The resolved values, including the contents of any `env_file` or `label_file`, are uploaded and stored with the release.

---

### Compose fields that are now rejected

The following fields were previously accepted with the warning `uses compose fields that may not be supported on legacy Supervisor versions`. No Supervisor supports them yet, so they are now rejected with `service uses compose fields that no Supervisor supports yet`:

* `cgroup`, `cpu_rt_runtime`, `cpu_rt_period`, `cpus`, `device_cgroup_rules` and `uts`
* `pid: service:<name>`
* `healthcheck.start_interval`
* `ipv6_address`, `mac_address`, `driver_opts`, `gw_priority` and `priority` on a service's network

The following fields are now rejected outright with `service.<field> is not allowed`:

* `attach`, `post_start` and `pre_stop`, which were previously accepted with the same warning as above
* `volumes_from`, for any value. Previously only `container:<id>` references were rejected.
* `models` and `provider`

The following are also rejected:

* `interface_name` on a service's network
* A port that sets a host IP without a host port, such as `127.0.0.1::80`

Remove these fields from your compose file to build and deploy as before.

---

### Compose fields that are now accepted or handled differently

* `runtime`, previously rejected, is accepted. A release that uses `runtime` or `annotations` requires Supervisor v19.3.0 or later, and devices with an older Supervisor reject it. A service that uses either can't also have a `contract.yml` in its build context, which fails with `Multiple contracts found for service <name>`. Declare its requirements with `io.balena.features.requires.*` labels instead, such as `io.balena.features.requires.sw.l4t: '>=32'`.
* Services with `profiles` are kept in the release, and `balena deploy` registers their profiles. Such services were previously always dropped from the release. `balena push` doesn't support `profiles` yet and refuses a compose file that uses them.

---

## Migrating to balena CLI v22

This guide outlines the changes introduced in balena CLI v22 and provides instructions for when and how to migrate.

---

### For Installer Users (Windows .exe, macOS .pkg)

If you are using the Windows executable (.exe) or macOS package (.pkg) installers, **no changes** are required for this update. You can continue to use the installers as before.

---

### For npm Installation Users

If you installed balena CLI via npm, **no changes** are required for this update. Your existing installation and update process remains the same.

---

### For Standalone Installation Users

Users of the standalone balena CLI will need to make the following adjustments:

1.  **Archive Format Change**: The distribution archive format has changed from `.zip` to `.tar.gz`. You will need to use the `tar` command instead of `unzip` to extract the CLI.

    * **Previous command (v21.x.x and older):**
        ```bash
        unzip balena-cli-v21.1.12-linux-x64-standalone.zip
        ```
    * **New command (v22.0.0 and newer):**
        ```bash
        tar -xzf balena-cli-v22.0.0-linux-x64-standalone.tar.gz
        ```

2.  **Executable Path Change**: The path to the balena CLI executable within the extracted folder has been updated.

    * **Previous path (v21.x.x and older):**
        ```
        balena-cli/balena
        ```
    * **New path (v22.0.0 and newer):**
        ```
        balena/bin/balena
        ```

Please update your scripts and any aliases to reflect these changes if you are using the standalone version.
