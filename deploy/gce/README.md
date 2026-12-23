# Deploy Tapjob on the shared GCE VM

CI builds Tapjob on Ubuntu 24.04 Linux x64 with Node.js 24 and pnpm 12, packages a self-contained production release archive (`api/` + `web/dist/`), and runs the full Playwright browser suite against that extracted release. A successful push to `master` uploads the archive. When deployment is enabled (`TAPJOB_DEPLOY_ENABLED=true`), the `deploy` job downloads the archive by artifact ID, verifies the commit is still current `master`, and streams it through IAP SSH to `medspread-dev`.

On the VM, `/opt/tapjob/current` points to `releases/current`, and the restricted `tapjob-deploy` account unpacks and activates releases inside `/opt/tapjob/releases`. The SQLite database (`/var/lib/tapjob/tapjob.sqlite`) and secrets (`/etc/tapjob/oauth.env`, `/etc/tapjob/operator.env`) remain outside the deploy user's access and are preserved across deploys.

## One-time GCP and GitHub setup

1. Create a dedicated Google service account (`tapjob-deploy@medspread-pixel-f5d8ca.iam.gserviceaccount.com`) and a dedicated GitHub OIDC provider (`github`) in its own workload identity pool (`tapjob-github`). Map `google.subject=assertion.sub` and `attribute.repository_id=assertion.repository_id`. Restrict the provider with:

   ```cel
   assertion.repository_id == '1507965683' &&
   assertion.repository_owner_id == '172932' &&
   assertion.ref == 'refs/heads/master' &&
   assertion.event_name == 'push' &&
   assertion.workflow_ref == 'octadecimal/tapjob/.github/workflows/ci.yml@refs/heads/master' &&
   assertion.environment == 'production'
   ```

2. On the service account, grant `roles/iam.workloadIdentityUser` to `principalSet://iam.googleapis.com/projects/657337106361/locations/global/workloadIdentityPools/tapjob-github/attribute.repository_id/1507965683`. On `medspread-dev`, grant `roles/iap.tunnelResourceAccessor` with `destination.port == 22`. At the project level, grant a custom role (`tapjobTunnelDiscovery`) with `compute.instances.get` and `compute.instances.list`.
3. Create a GitHub environment named `production` limited to `master` and configure:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `TAPJOB_GCP_PROJECT` | Environment variable | `medspread-pixel-f5d8ca` |
   | `TAPJOB_GCP_ZONE` | Environment variable | `us-west1-b` |
   | `TAPJOB_GCP_VM` | Environment variable | `medspread-dev` |
   | `TAPJOB_GCP_WIF_PROVIDER` | Environment variable | `projects/657337106361/locations/global/workloadIdentityPools/tapjob-github/providers/github` |
   | `TAPJOB_GCP_DEPLOY_SERVICE_ACCOUNT` | Environment variable | `tapjob-deploy@medspread-pixel-f5d8ca.iam.gserviceaccount.com` |
   | `TAPJOB_SSH_KNOWN_HOST` | Environment variable | `tapjob-gce ssh-ed25519 <HOST_PUBLIC_KEY>` |
   | `TAPJOB_SSH_PRIVATE_KEY` | Environment secret | Dedicated Ed25519 private key |
   | `TAPJOB_DEPLOY_ENABLED` | Repository variable | `true` |

## One-time VM setup

From the reviewed `deploy/gce` directory on `medspread-dev`:

```sh
sudo useradd --system --user-group --home-dir /opt/tapjob --shell /bin/sh tapjob-deploy
sudo install -d -o root -g root -m 0755 /opt/tapjob /usr/local/libexec
sudo install -d -o tapjob-deploy -g tapjob -m 2750 /opt/tapjob/releases
sudo chown -R tapjob-deploy:tapjob /opt/tapjob/releases
sudo chmod -R g+rX,o-rwx /opt/tapjob/releases
sudo install -o root -g root -m 0644 activate-release.sh /usr/local/libexec/tapjob-activate
sudo visudo -cf sudoers
sudo install -o root -g root -m 0440 sudoers /etc/sudoers.d/tapjob
sed 's/^/from="35.235.240.0\/20",restrict /' /path/to/tapjob-deploy.pub \
  | sudo tee /etc/ssh/tapjob-deploy.keys >/dev/null
sudo chown root:root /etc/ssh/tapjob-deploy.keys
sudo chmod 0644 /etc/ssh/tapjob-deploy.keys
sudo install -o root -g root -m 0644 sshd.conf /etc/ssh/sshd_config.d/92-tapjob.conf
sudo sshd -t
sudo sshd -T -C user=tapjob-deploy,host=localhost,addr=35.235.240.1
sudo systemctl reload ssh
```

Ensure `/opt/tapjob/releases/current` points to the active release directory and `/opt/tapjob/current` points to `releases/current`.

## Operations and rollback

- Pause automatic deployments by setting the repository variable `TAPJOB_DEPLOY_ENABLED=false`.
- Roll back to the previous healthy release from an operator SSH session:

```sh
cd /opt/tapjob
sudo -u tapjob-deploy /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin \
  /bin/bash /usr/local/libexec/tapjob-activate rollback
```
