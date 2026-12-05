import { execFileSync } from 'node:child_process';

export function verifyCloudPin(pin) {
  // Fixed read-only command, no env/secret retrieval, no credentials persisted.
  const command = `gcloud run services describe ${pin.cloudRevision.replace(/-\d{5}-[^-]+$/, '')} --region=europe-central2 --project=composite-ally-360719 --format="json(status.traffic)"`;
  let response;
  const failedAttempts=[];
  for(let attempt=0;attempt<2;attempt++) {
    try { response = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8', timeout: 45000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).replace(/^\uFEFF/,'')); break; }
    catch(error) { failedAttempts.push({code:error.code ?? null,status:error.status ?? null,signal:error.signal ?? null}); }
  }
  if(!response)return { status: 'not_checked', failedAttempts, reason: 'Cloud provenance check failed. Run the governing playbook preflight; no bypass.' };
  const traffic = response.status?.traffic ?? [];
  const accepted = traffic.length === 1 && traffic[0].revisionName === pin.cloudRevision && traffic[0].percent === 100;
  return { status: accepted ? 'passed' : 'not_checked', expected: pin.cloudRevision, traffic, failedAttempts, reason: accepted ? undefined : 'Deployment changed or traffic is split. Baseline/target must not be silently replaced.' };
}
