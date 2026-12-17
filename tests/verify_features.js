const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3458;
const BASE = `http://127.0.0.1:${PORT}`;

async function waitForServer(retries = 25) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(`${BASE}/`);
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Server failed to start on port ' + PORT);
}

async function api(route, token, body = null, method = 'POST') {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {})
  });
  return { status: res.status, data: await res.json() };
}

(async () => {
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), AUTHORIZED_TEST_MODE: 'true' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitForServer();

    // Login as DEMO123 sandbox user
    const login = await api('/api/initialize', null, { username: 'DEMO123', password: 'demo' });
    assert.strictEqual(login.status, 200, 'Login should succeed');
    const token = login.data.dex_token || login.data.session_token || login.data.token;
    assert.ok(token, 'Auth token must be returned');

    // Feature 1: Assignment Management (upload past-deadline, replace, delete, sync-status)
    const assList = await api('/api/getAssignments', token, {});
    assert.strictEqual(assList.status, 200);
    assert.ok(Array.isArray(assList.data.assignments) && assList.data.assignments.length > 0, 'Assignments must exist');
    const targetAss = assList.data.assignments.find(a => a.status === 'Pending') || assList.data.assignments[0];

    const upload1 = await api('/api/assignment/submit', token, {
      assignment_id: targetAss.id,
      sub_id: targetAss.subId || '',
      file_name: 'test_upload_v1.pdf',
      file_data: 'data:application/pdf;base64,JVBERi0xLjQK',
      remarks: 'Automated test upload v1'
    });
    assert.strictEqual(upload1.status, 200);
    assert.strictEqual(upload1.data.ok, true);
    assert.strictEqual(upload1.data.assignment.submitted_file, 'test_upload_v1.pdf');
    assert.ok(upload1.data.syncVerification && upload1.data.syncVerification.status, 'syncVerification must be present');

    const replace1 = await api('/api/assignment/submit', token, {
      assignment_id: targetAss.id,
      sub_id: targetAss.subId || '',
      file_name: 'test_upload_v2.pdf',
      file_data: 'data:application/pdf;base64,JVBERi0xLjQK',
      remarks: 'Automated test replace v2',
      replace_existing: true
    });
    assert.strictEqual(replace1.status, 200);
    assert.strictEqual(replace1.data.ok, true);
    assert.strictEqual(replace1.data.assignment.submitted_file, 'test_upload_v2.pdf');

    const del1 = await api('/api/assignment/delete', token, {
      assignment_id: targetAss.id,
      sub_id: targetAss.subId || '',
      attachment: 'test_upload_v2.pdf'
    });
    assert.strictEqual(del1.status, 200);
    assert.strictEqual(del1.data.ok, true);
    assert.strictEqual(del1.data.assignment.status, 'Pending');
    assert.strictEqual(del1.data.assignment.submitted_file, null);

    const syncCheck = await api('/api/assignment/sync-status', token, {});
    assert.strictEqual(syncCheck.status, 200);
    assert.strictEqual(syncCheck.data.ok, true);
    assert.ok(syncCheck.data.syncMap && Object.keys(syncCheck.data.syncMap).length > 0, 'syncMap must contain entries');

    // Feature 2: Test Automation (validate key, auto-select, submit, verify score)
    const autoAttempt = await api('/api/exam/auto-attempt', token, { exam_id: '120204' });
    assert.strictEqual(autoAttempt.status, 200);
    assert.strictEqual(autoAttempt.data.ok, true);
    assert.strictEqual(autoAttempt.data.validation.totalQuestions, 10);
    assert.strictEqual(autoAttempt.data.validation.keyedCount, 10);
    assert.strictEqual(autoAttempt.data.validation.invalidKeyCount, 0);
    assert.strictEqual(autoAttempt.data.validation.scoreVerified, true);
    assert.strictEqual(autoAttempt.data.score, 10);
    assert.strictEqual(autoAttempt.data.totalMarks, 10);
    assert.strictEqual(autoAttempt.data.percentage, 100);

    // Feature 3: Test Availability (out-of-window start, questions, submit + syncVerification)
    const startRes = await api('/api/exam/start', token, { exam_id: '120204' });
    assert.strictEqual(startRes.status, 200);
    assert.strictEqual(startRes.data.ok, true);

    const qRes = await api('/api/exam/questions', token, { exam_id: '120204', mode: 'take' });
    assert.strictEqual(qRes.status, 200);
    assert.strictEqual(qRes.data.questions.length, 10);
    assert.ok(qRes.data.questions.every(q => Boolean(q.correctAnswerId)), 'All 10 questions should have correctAnswerId');

    const subRes = await api('/api/exam/submit', token, {
      exam_id: '120204',
      answers: autoAttempt.data.answers,
      submission_type: 'submit'
    });
    assert.strictEqual(subRes.status, 200);
    assert.strictEqual(subRes.data.ok, true);
    assert.strictEqual(subRes.data.score, 10);
    assert.ok(subRes.data.syncVerification && subRes.data.syncVerification.status, 'Exam syncVerification must be present');

    console.log('ALL FEATURE VERIFICATION CHECKS PASSED:', {
      assignmentUpload: upload1.data.assignment.submitted_file,
      assignmentReplace: replace1.data.assignment.submitted_file,
      assignmentDeleteStatus: del1.data.assignment.status,
      syncMapEntries: Object.keys(syncCheck.data.syncMap).length,
      autoAttemptScore: `${autoAttempt.data.score}/${autoAttempt.data.totalMarks}`,
      keyedQuestions: `${autoAttempt.data.validation.keyedCount}/${autoAttempt.data.validation.totalQuestions}`,
      scoreVerified: autoAttempt.data.validation.scoreVerified
    });
  } finally {
    serverProc.kill();
  }
})();
