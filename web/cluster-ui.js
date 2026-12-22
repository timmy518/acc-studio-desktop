'use strict';
const $ = id => document.getElementById(id);
const setOut = (id, v) => { $(id).textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2); };
const msg = (v, err = false) => { setOut('status', v); $('status').className = err ? 'error' : ''; };

async function api(url, body) {
  const res = await fetch(url, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || ('HTTP ' + res.status));
  return data;
}

// The public-push check names what it found in English ('forbidden word "x" @ file'); the record keeps that text and the page
// shows the kind in its own language.
const PUSH_KINDS = { 'forbidden word': T('금지어'), 'email': T('이메일 주소'), 'user folder path': T('사용자 폴더 경로'), 'public IP': T('공인 IP'), 'IPv6 address': T('IPv6 주소'), 'DDNS host': T('DDNS 호스트') };
const pushKinds = s => String(s || '').replace(/(^|— |; )(forbidden word|email|user folder path|public IP|IPv6 address|DDNS host)(?= ")/g, (m, lead, kind) => lead + PUSH_KINDS[kind]);

function el(tag, text) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  return n;
}

const gib = bytes => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GiB'
  : bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + ' MiB'
  : bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : bytes + ' B';
function centralPanel(st) {
  const c = st.central;
  $('nasPanel').hidden = !c;
  if (!c) return;
  const workers = st.workers.filter(w => w.protocol === 1);
  const running = st.tasks.filter(t => t.jobId && ['assigned', 'running', 'queued'].includes(t.status));
  const projects = new Map(c.projects.map(p => [p.cwd, p]));
  const label = c.standby ? T('열람 전용') : T('연결됨');
  $('nasState').textContent = '● ' + label;
  $('nasState').className = c.standby ? 'standby' : '';
  $('nasIdentity').textContent = location.origin + '\n' + c.id;
  const facts = [[T('NAS 여유 공간'), gib(c.availableBytes)], [T('연결된 PC'), workers.filter(w => w.status === 'online').length],
    [T('실행 중'), running.filter(t => t.status === 'running').length], [T('대기 중'), c.queued + running.filter(t => t.status !== 'running').length]];
  $('nasFacts').replaceChildren(...facts.map(([title, value]) => {
    const row = el('div', title); row.append(el('strong', value)); return row;
  }));
  $('nasRuns').replaceChildren();
  for (const task of running) {
    const row = el('div'); row.className = 'nas-run';
    row.append(el('span', [task.requireAgent, task.assignedHost || T('배정 대기'), task.interrupted ? T('PC 연결 끊김') : task.jobId].join(' · ')));
    if (task.interrupted && !c.standby) {
      const end = el('button', T('중단 상태 확인'));
      end.onclick = async () => {
        const value = prompt(T('해당 PC에서 실행이 끝났는지 확인하세요. 이 작업의 뒤늦은 저장을 차단하려면 다음 번호를 입력하세요.\n{0}', task.taskId));
        if (!value) return;
        try { await api('/api/cluster/reconcile', { taskId: task.taskId, confirm: value }); await loadAll(); }
        catch (e) { msg(e.message, true); }
      };
      row.append(end);
    }
    $('nasRuns').append(row);
  }
  const project = $('nasProject'), mode = $('nasMode'), worker = $('nasWorker'), binding = $('nasBinding');
  $('nasFields').disabled = c.standby || !projects.size;
  const last = project.value;
  project.replaceChildren(...Array.from(projects.keys(), cwd => new Option(cwd, cwd)));
  if (projects.has(last)) project.value = last;
  function bindOptions(selected) {
    const names = workers.find(w => w.workerId === worker.value)?.bindings || [];
    binding.replaceChildren(new Option(T('폴더 선택'), ''), ...names.map(n => new Option(n, n)));
    if (selected && !names.includes(selected)) binding.add(new Option(selected, selected));
    binding.value = selected || '';
  }
  let estimateId = 0;
  function invalidateEstimate() { ++estimateId; $('nasBytes').textContent = ''; }
  function describe() {
    invalidateEstimate();
    $('nasBindingRow').hidden = mode.value !== 'bound';
    $('nasCopy').hidden = mode.value !== 'copy';
    worker.required = binding.required = mode.value === 'bound';
    worker.disabled = mode.value === 'hold';
    $('nasHint').className = mode.value === 'hold' ? 'meta warn' : 'meta';
    $('nasHint').textContent = ({
      copy: T('변경한 파일만 NAS에 저장합니다. 충돌하거나 전송하지 못한 사본은 PC에 남습니다. 캐시와 작업 사본의 용량은 별도입니다.'),
      bound: T('원본 파일은 지정한 PC에 남습니다. NAS는 대화와 작업 기록을 보관합니다.'),
      chat: T('기존 프로젝트 파일은 내려받지 않습니다. 새로 만든 파일은 NAS 프로젝트에 저장합니다.'),
      hold: T('원본을 옮기거나 PC 폴더를 연결하기 전까지 이 프로젝트에서 실행하지 않습니다.'),
    })[mode.value];
  }
  function populate(p) {
    if (!p) return;
    $('nasResult').textContent = '';
    mode.value = p.mode;
    worker.replaceChildren(new Option(T('자동 선택'), ''), ...workers.map(w => new Option(w.hostname + ' · ' + w.workerId, w.workerId)));
    if (p.worker && !workers.some(w => w.workerId === p.worker)) worker.add(new Option(p.worker + ' · ' + T('오프라인'), p.worker));
    worker.value = p.worker || '';
    bindOptions(p.binding);
    $('nasInclude').value = (p.include || []).join('\n');
    $('nasExclude').value = (p.exclude || []).join('\n');
    $('nasCache').value = p.cacheGiB ?? '';
    $('nasKeep').checked = !!p.keep;
    describe();
  }
  project.onchange = () => populate(projects.get(project.value));
  mode.onchange = describe;
  worker.onchange = () => { invalidateEstimate(); bindOptions(''); };
  for (const key of ['nasInclude', 'nasExclude', 'nasCache']) $(key).oninput = invalidateEstimate;
  function selection() {
    const lines = id => $(id).value.split('\n').map(v => v.trim().replace(/\\/g, '/')).filter(Boolean);
    return { cwd: project.value, mode: mode.value, worker: mode.value === 'hold' ? '' : worker.value,
      binding: binding.value, ...(mode.value === 'copy' && { include: lines('nasInclude'), exclude: lines('nasExclude'),
        keep: $('nasKeep').checked, cacheGiB: $('nasCache').value }) };
  }
  $('nasEstimate').onclick = async () => {
    const n = ++estimateId;
    const form = selection();
    $('nasEstimate').disabled = true;
    $('nasBytes').textContent = T('계산 중…');
    try {
      const x = await api('/api/cluster/estimate', form);
      if (n !== estimateId) return;
      const pc = workers.find(w => w.workerId === form.worker);
      const budget = Math.min(pc?.cacheBytes ?? Infinity, (form.cacheGiB === '' ? Infinity : Number(form.cacheGiB) * 1024 ** 3));
      let title = T('작업 사본 {0}개 · {1} (첨부와 새 파일 제외)', x.files, gib(x.bytes));
      if (Number.isFinite(budget)) title += ' · ' + T('캐시 추가 최대 {0}', gib(Math.min(budget, x.bytes)));
      if (pc?.diskFree != null) title += ' · ' + T('PC 여유 {0}', gib(pc.diskFree));
      if (pc?.diskFree < x.bytes) title += ' · ' + T('공간 부족 가능');
      $('nasBytes').textContent = title;
    } catch (err) { if (n === estimateId) $('nasBytes').textContent = err.message; }
    finally { $('nasEstimate').disabled = false; }
  };
  $('nasForm').onsubmit = async e => {
    e.preventDefault();
    const value = selection();
    $('nasFields').disabled = true;
    try {
      const result = await api('/api/cluster/project', value);
      projects.set(project.value, result.policy);
      $('nasResult').textContent = T('이 프로젝트의 다음 요청부터 적용합니다.');
    } catch (err) { $('nasResult').textContent = err.message; }
    finally { $('nasFields').disabled = c.standby; }
  };
  populate(projects.get(project.value));
}

async function loadAll() {
  msg(T('불러오는 중…'));
  try {
    const [st, pj, gl, ap] = await Promise.all([
      api('/api/cluster/status'),
      api('/api/work-versions/projects').catch(() => ({ projects: [], catalog: [] })),
      api('/api/work-versions/github-list').catch(() => null),
      api('/api/work-versions/autopush/status').catch(() => null)
    ]);
    centralPanel(st);
    if (gl) {
      if (gl.topicUrl) { $('ghTopicLink').href = gl.topicUrl; $('ghTopicLink').hidden = false; }
      else $('ghTopicLink').hidden = true;
      if (gl.listUrl) { $('ghListLink').href = gl.listUrl; $('ghListLink').hidden = false; }
      else $('ghListLink').hidden = true;
      setOut('ghListMeta', gl.ok
        ? (gl.list ? T`연동 완료 · 계정 ${gl.login} · 리스트 "${gl.list.name}" (${gl.list.isPrivate ? T('비공개') : T('공개')}) · 토픽 #${gl.topic}` : T`계정 ${gl.login} · 아직 "AI-Agents" 리스트 미생성 (위 버튼 클릭 또는 gh auth refresh -s user 후 생성) · 토픽 #${gl.topic} 즉시 사용 가능`)
        : (gl.error || T('확인 실패')));
    }

    const c = st.coordinator;
    setOut('coordMeta', T`${c.hostname} (${c.role}) · ${c.platform} · CPU ${c.cpus}코어 · 여유 RAM ${c.memFreeMb}/${c.memTotalMb} MiB\n온라인 워커 ${st.onlineWorkers}대 · 합산 CPU ${st.totalCpus}코어 · 합산 여유 RAM ${st.totalMemFreeMb} MiB`);

    const caps = st.capabilities || {};
    $('capList').replaceChildren(...Object.entries(caps).map(([k, v]) =>
      el('div', `${v.installed ? '✓' : '×'} ${k}: ${v.installed ? (v.version || v.path) : T('미설치')}`)
    ));

    const ts = st.tailscale || {};
    const tsBox = $('tsList');
    tsBox.replaceChildren();
    if (st.central && !ts.available) tsBox.append(el('div', T('Tailscale 연결 상태는 NAS의 전용 컨테이너에서 확인하세요.')));
    else if (!ts.available) tsBox.append(el('div', T('Tailscale CLI 미설치')));
    else {
      if (ts.self) tsBox.append(el('div', T`본인: ${ts.self.hostname} (${(ts.self.ips || [])[0] || '-'})`));
      for (const p of ts.peers || []) {
        tsBox.append(el('div', `${p.online ? '●' : '○'} ${p.hostname} · ${(p.ips || [])[0] || '-'} (${p.os})`));
      }
    }

    const host = (ts.self?.ips?.[0]) || location.hostname;
    const port = location.port || '47862';
    setOut('joinCmd', `node bin/worker.js --coordinator http://${host}:${port} --token ${st.clusterTokenHint || '<CLUSTER_TOKEN>'} --max-jobs 4`);
    // the real token only in a window opened on this PC; without CLUSTER_TOKEN the server makes a new one at every start
    $('joinNote').textContent = !st.clusterTokenConfigured ? T('CLUSTER_TOKEN이 정해져 있지 않아 서버를 다시 시작할 때마다 열쇠가 바뀝니다. 워커를 계속 쓰려면 서버를 CLUSTER_TOKEN 환경 변수와 함께 시작하세요.')
      : st.clusterTokenHint ? T('이 PC에서 연 창이라 실제 열쇠를 넣어 보여 줍니다. 다른 사람에게 보이지 않게 하세요.') : T('<CLUSTER_TOKEN> 자리에 서버를 시작할 때 정한 CLUSTER_TOKEN 값을 넣으세요.');

    if (st.central) {
      setOut('joinCmd', 'node bin/worker.js --home "<WORKER_HOME>" --coordinator ' + location.origin + ' --server-id ' + st.central.id);
      $('joinNote').textContent = T('이전 도구가 만든 워커 폴더를 지정하세요. 다른 PC를 추가할 때는 NAS 컨테이너에서 central-control.js enroll로 새 폴더를 발급하세요.');
    }
    const wl = $('workerList');
    wl.replaceChildren();
    if (!st.workers.length) {
      wl.append(el('p', T('아직 연결된 원격 워커 PC가 없습니다. 위 명령으로 데스크톱·노트북을 연결하세요.')));
    } else {
      for (const w of st.workers) {
        const card = el('article');
        card.append(
          el('strong', `${w.status === 'online' ? '●' : '○'} ${w.hostname} (${w.workerId})`),
          el('div', T`${w.platform} · Tailscale ${w.tailscaleIp || '-'} · CPU ${w.cpus} · 여유 RAM ${w.memFreeMb} MiB · 활성 ${w.activeJobs}/${w.maxJobs > 0 ? w.maxJobs : T('무제한')}`),
          el('div', T`모델 CLI: ${(w.agents || []).join(', ') || T('없음')} · 도구: ${(w.tools || []).join(', ') || T('없음')}`)
        );
        if (st.central && w.diskFree != null) {
          const cap = w.cacheBytes === Number.MAX_SAFE_INTEGER ? T('무제한') : gib(w.cacheBytes || 0);
          card.append(el('div', T('디스크 여유 {0} · 다운로드 캐시 상한 {1}', gib(w.diskFree), cap)));
        }
        wl.append(card);
      }
    }

    const tl = $('taskList');
    tl.replaceChildren();
    if (!st.tasks.length) tl.append(el('div', T('최근 분산 작업 없음')));
    else {
      for (const t of st.tasks.slice(0, 20)) {
        tl.append(el('div', T`[${t.status}] ${t.label} · 워커 ${t.assignedHost || '-'} · ${t.createdAt}`));
      }
    }

    const pl = $('projList');
    pl.replaceChildren();
    if (!(pj.projects || []).length) {
      pl.append(el('p', T('등록된 외부 프로젝트가 없습니다.')));
    } else {
      for (const p of pj.projects) {
        const row = el('article');
        const rm = el('button', T('등록 해제'));
        rm.onclick = async () => {
          if (!confirm(T`"${p.name}" 등록을 해제할까요? (실제 파일은 삭제되지 않습니다)`)) return;
          await api('/api/work-versions/projects', { op: 'unregister', projectId: p.project_id });
          await loadAll();
        };
        row.append(
          el('strong', `${p.name} (${p.project_id})`),
          el('div', T`폴더: ${p.folder}`),
          el('div', T`자료 폴더: ${p.materials_dir || T('기본')} · GitHub: ${p.github_repo || T('미연결')}`)
        );
        // GitHub auto-push of this project: on or off, whether a public repository may receive it, the words that must
        // never go public, and how the last push went. Turning a push on asks once more (it publishes).
        const meta = p.meta || {};
        const save = async (patch, question) => {
          if (question && !confirm(question)) return;
          try { await api('/api/work-versions/projects', { folder: p.folder, ...patch, meta: { trackMode: meta.trackMode, ...(patch.meta || {}) } }); await loadAll(); }
          catch (e) { msg(e.message, true); }
        };
        const push = el('div');
        const pushBtn = el('button', p.auto_push ? T('끄기') : T('켜기'));
        pushBtn.onclick = () => p.auto_push ? save({ autoPush: false }) : save({ autoPush: true }, T('턴이 끝날 때마다 이 폴더에서 그 턴이 바꾼 파일을 커밋해 GitHub({0})에 푸시합니다. 계속할까요?', p.github_repo || T('이름은 처음 푸시할 때 정해짐')));
        push.append(el('span', p.auto_push ? T('GitHub 자동 푸시: 켜짐') : T('GitHub 자동 푸시: 꺼짐')), ' ', pushBtn);
        const pub = el('div');
        const pubBtn = el('button', meta.allowPublicPush ? T('막기') : T('허용'));
        pubBtn.onclick = () => meta.allowPublicPush ? save({ meta: { allowPublicPush: false } }) : save({ meta: { allowPublicPush: true } }, T('GitHub 저장소가 공개여도 자동 푸시합니다. 푸시할 때마다 새로 올라가는 내용에 이메일 주소, 사용자 폴더 경로, IP 주소, DDNS 주소, 금지어가 있으면 그 푸시는 막힙니다. 계속할까요?'));
        pub.append(el('span', meta.allowPublicPush ? T('공개 저장소에도 푸시: 허용') : T('공개 저장소에도 푸시: 막음 (비공개 저장소에만 푸시)')), ' ', pubBtn);
        row.append(push, pub);
        if (meta.allowPublicPush) {
          const words = el('input');
          words.type = 'text'; words.style.width = '100%';
          words.value = (meta.publicDeny || []).join(', ');
          words.placeholder = T('공개로 올리면 안 되는 말 (쉼표로 구분: 실명, 집 도메인 등)');
          const wordsBtn = el('button', T('금지어 저장'));
          wordsBtn.onclick = () => save({ meta: { publicDeny: words.value.split(/[,\n]/).map(s => s.trim()).filter(Boolean) } });
          const box = el('div'); box.append(words, wordsBtn); row.append(box);
        }
        const last = ((ap && ap.recent) || []).find(r => r.project_id === p.project_id);
        if (last) {
          const when = new Date(last.at).toLocaleString(I18N.locale);
          row.append(el('div', !last.ok ? T('마지막 자동 푸시: 실패 · {0} · {1}', when, pushKinds(last.error)) : last.pushed ? T('마지막 자동 푸시: 성공 · {0}', when) : T('마지막 자동 푸시: 보낼 것 없음 · {0}', when)));
        }
        row.append(rm);
        pl.append(row);
      }
    }
    msg(T('최신 상태로 불러왔습니다.'));
  } catch (e) {
    msg(e.message, true);
  }
}

$('refreshBtn').onclick = loadAll;

$('fanRun').onclick = async () => {
  try {
    msg(T('다기기 병렬 연산 실행 중…'));
    const runtime = $('fanRuntime').value;
    const lines = $('fanScripts').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!lines.length) throw Error(T('실행할 스크립트 줄을 입력하세요.'));
    const tasks = lines.map((script, i) => ({ kind: 'compute', label: `fanout-${i + 1}`, payload: { runtime, script } }));
    const res = await api('/api/cluster/fanout', { tasks });
    setOut('fanOut', res);
    msg(T`분산 완료: ${res.succeeded}/${res.total} 성공 (사용 워커: ${res.workersUsed.join(', ')})`);
    await loadAll();
  } catch (e) {
    msg(e.message, true);
  }
};

// Registering and the GitHub list changes ask once more first, and the register button stays off while it runs (the user's request, 2026-12-09).
$('regBtn').onclick = async () => {
  const btn = $('regBtn');
  const body = {
    folder: $('regFolder').value.trim(),
    name: $('regName').value.trim() || undefined,
    projectId: $('regId').value.trim() || undefined,
    materialsDir: $('regMat').value.trim() || undefined,
    githubRepo: $('regGh').value.trim() || undefined
  };
  if (!body.folder) { msg(T('등록할 프로젝트 폴더 경로를 입력하세요.'), true); return; }
  const lines = [T('이 폴더를 프로젝트로 등록할까요? (이미 등록된 폴더면 정보를 갱신합니다)'), body.folder,
    body.name && T`이름: ${body.name}`, body.projectId && T`고유코드: ${body.projectId}`, body.githubRepo && `GitHub: ${body.githubRepo}`];
  if (!confirm(lines.filter(Boolean).join('\n'))) return;
  btn.disabled = true;
  try {
    msg(T('프로젝트 등록 중…'));
    const r = await api('/api/work-versions/projects', body);
    msg(T`등록 완료: ${r.name} (${r.project_id})`);
    await loadAll();
  } catch (e) {
    msg(e.message, true);
  } finally {
    btn.disabled = false;
  }
};

$('anaBtn').onclick = async () => {
  try {
    msg(T('기존 프로젝트 읽기 전용 분석 중…'));
    const r = await api('/api/work-versions/analyze', { folder: $('anaFolder').value.trim() });
    setOut('anaOut', r);
    msg(T`분석 완료: 총 ${r.summary.totalFiles}개 (코드 ${r.summary.codeGitFiles} / 자료 ${r.summary.materialsFiles} / 구버전 추정 ${r.summary.suspectedOldFiles} / 중복 ${r.summary.exactDuplicateFiles})`);
  } catch (e) {
    msg(e.message, true);
  }
};

$('ghListEnsure').onclick = async () => {
  if (!confirm(T('GitHub 계정에 「AI-Agents」 리스트가 없으면 만듭니다. GitHub에 바로 반영됩니다. 계속할까요?'))) return;
  try {
    msg(T('AI-Agents 리스트 생성·확인 중…'));
    const r = await api('/api/work-versions/github-list', { op: 'ensure' });
    setOut('ghListOut', r);
    if (r.ok && r.listUrl) { $('ghListLink').href = r.listUrl; $('ghListLink').hidden = false; msg(T('AI-Agents 리스트 준비 완료!')); }
    else msg(r.error || T('권한 확인 필요'), true);
    await loadAll();
  } catch (e) { msg(e.message, true); }
};

$('ghTagBtn').onclick = async () => {
  try {
    const repo = $('ghTagRepo').value.trim();
    if (!repo) throw Error(T('레포 주소 또는 owner/repo를 입력하세요.'));
    if (!confirm(T`${repo} 저장소에 토픽을 붙이고 「AI-Agents」 리스트에 넣을까요? GitHub에 바로 반영됩니다.`)) return;
    msg(T('토픽·리스트 자동 적용 중…'));
    const r = await api('/api/work-versions/github-list', { op: 'tag', repo });
    setOut('ghListOut', r);
    msg(r.ok ? T`적용 완료 (토픽: ${r.topicAdded ? T('성공') : T('실패')}, 리스트: ${r.listAdded ? T('성공') : T('권한 필요')})` : (r.error || T('적용 실패')), !r.ok);
  } catch (e) { msg(e.message, true); }
};

loadAll();
