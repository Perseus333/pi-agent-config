---
name: ivy-safety
description: Load together with lean-code before ANY task in the IVY NixOS config or touching the hosts venti and xiao, including edits, reviews, debugging, adding services, firewall, WireGuard, SSH, secrets, hardening, boot, storage and SSH inspection. Sets safety, security, proof and host access rules.
---

# IVY safety

Adds to lean-code and wins where they conflict. "normal mode" does not turn this off.
Order: security and data safety > correctness > proof > minimalism > speed.

## Host access
Allowed: local eval and build, `test-nixos`, and read-only SSH with `ssh -a -o ConnectTimeout=10 <host>`.
Never run `switch-nixos` under any circumstances.
If there are permissions issues, tell the user and defer this for later.

Read-only means: `systemctl status|cat|is-active|is-failed|list-units`,
`systemctl show -p <property>`, `systemd-analyze security <unit>`,
`journalctl -u <unit> -b -n 100 --no-pager`, `ss -tuln`, `ip addr|route`, `dig`,
`curl -sSI`, `ls`, `stat`, `findmnt`, `zpool status`, `zfs list`.

Anything else is the user's to run. Print the exact command and wait. This includes
`sudo` (so `nft list ruleset` and `nsenter`), `nixos-rebuild boot|switch`,
`switch-nixos`, `deploy`, `disko`, `sops`, restarts, and any write, delete or rollback.
Temporary files go in `/tmp`, never inside the repository.

## Secrets
- Everything you read leaves the machine for the model provider.
- Never read, decrypt or print age keys, private keys, `/run/secrets*`, env files of
  running services or `/proc/*/environ`.
- Never put a secret in a Nix string or the store. Use `sops.secrets` or
  `sops.templates` with the narrowest owner and `.sops.yaml` recipients.
- If a secret appears in output, stop and say where, without repeating it.

## Invariants
Changing any of these needs an explicit request and a stated consequence.
- `publicPorts` stays empty. Ports open only through `fw-zones-conf.nix`, numbers
  come only from `port-map.nix`, web services bind `127.0.0.1` behind Caddy.
- Every service has an entry in the host's `hardening-assignments.nix`, starting
  at `[ ]`. Add a profile or `mkForce` only for an observed failure, the narrowest
  one that fixes it.
- SSH stays key-only with no root login.
- State that must survive reboot lives under a persisted dataset.
- Never regenerate `hardware.nix`, edit `disko.nix` as if it migrates a live disk,
  or update `flake.lock`.

## Traps
- Profiles apply with `mkDefault`: a module's own `serviceConfig` silently wins.
  Evaluate the final value.
- A wrong unit name in `hardening-assignments.nix` creates an empty unit and hardens
  nothing. Confirm the unit has an `ExecStart`.
- Flakes ignore untracked files. `git add -N` new files before evaluating.
- `nixos-rebuild test` does not exercise bootloader or initrd changes.

## Before editing
State in one line each, only if the change is security-relevant (network, auth,
secrets, permissions, hardening, boot, storage, backups):
- Risk: what gets exposed, lost or locked out.
- Proof: what must work and what must be refused.
- Recovery: how to get back if the host is unreachable or data is wrong.

If any of them is unknown, ask.
Changes to SSH, WireGuard, firewall, boot or storage go one at a time, never
bundled with other work.

## Proof
1. Before the change, `nix eval` the option or generated unit you mean to alter.
2. After it, eval again and confirm only the intended value moved.
3. Build every affected host; anything under `modules/` or `flake.nix` means both:
   `nix build .#nixosConfigurations.<host>.config.system.build.toplevel --no-link`
4. Run `nix flake check`.
5. Security-relevant: ask the user to run `test-nixos` for that host, then check
   over SSH that the allowed case works and the refused case fails. Boot and initrd
   changes need `switch`, a reboot and console access confirmed first.

A green build proves it builds, nothing more. Until step 5 passes, report
"built, not verified at runtime". A check you cannot run is listed with the command
for the user.

## Code
- Follow the existing layout in `docs/adding-services.md`: one concern per file.
- Reuse `ivy.*` options and `config.ports`. No new abstraction for a single use.
- Add no comments. Leave existing ones, and remove or correct any your change
  makes false.
- No commit or push unless asked. One logical change per diff.

## Report
Paths changed, each check with its result, what remains unverified, and the next
command for the user.
