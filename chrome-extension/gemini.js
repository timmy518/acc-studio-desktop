'use strict';

function drawGemini(d,mount) {
  const $=el;
  const {server,state,ended,workspace:hub,active,detail,current,changing,supported}=d;
  $('destLabel').textContent = T('ACC 서버', 'ACC server');
  $('retry').textContent = T('다시 찾기', 'Find again');
  $('end').textContent = T('연결 끊기', 'Disconnect');
  $('deny').textContent = T('거절', 'Decline');
  $('approve').textContent = T('이 질문만 보내기', 'Send this question');
  $('ordinary').textContent = T('일반 Chrome 탭으로 연결', 'Use as a regular Chrome tab');
  $('dismiss').textContent = T('닫기', 'Close');
  $('privacy').textContent = T(
    '같은 ACC 로그인에서 보낸 질문은 바로 전송됩니다. 자동 승인이 꺼져 있으면 다른 기기와 모델의 질문은 여기에서 확인합니다. Google 계정의 활동 설정이 적용됩니다.',
    'Questions from this ACC sign-in go straight to Gemini. When auto-approval is off, questions from other devices and models are reviewed here. Your Google activity settings apply.');
  const keep = T('두 탭을 열어 두세요. 팝업을 닫아도 최대 1시간 동안 연결됩니다.','Keep both tabs open. You can close the popup. The link lasts up to an hour.');
  const allLabel = T('이 계정으로 모든 ACC 대화 연결','Connect all ACC conversations with this account');
  $('account').textContent = allLabel;
  $('restoreLabel').textContent = T('Chrome을 다시 열 때 같은 계정이면 자동 연결', 'Reconnect to the same account when Chrome restarts');
  $('autoLabel').textContent = T('다른 기기·모델의 질문 자동 승인','Auto-approve questions from other devices and models');
  const auto = $('autoApprove');
  const autoInfo = T('이 서버에 HTTPS로 로그인한 다른 기기에서 보낸 질문·결과와, 같은 대화의 다른 AI 모델(ask_gemini_web)이 보낸 질문이 바로 전송됩니다.',
    'Send questions and shared results from HTTPS sign-ins on other devices, as well as questions from other AI models (ask_gemini_web) in this conversation, without another prompt.');
  $('autoInfo').textContent = autoInfo;
  $('scopeInfo').textContent = T('첫 질문에 대화별 Gemini 탭을 열고 이 프로필에서 이어갑니다.',
    'This profile remembers a separate Gemini chat for each conversation.');
  $('forgetThreads').textContent = T('저장한 대화 연결 지우기','Forget saved chat matches');
  const accountKeep = T('로그인한 ACC 탭을 열어 두면 팝업을 닫아도 연결됩니다.','Keep a signed-in ACC tab open. You can close this popup.');
  const check = T('Gemini 탭에서 전송 여부를 확인하세요. 자동으로 다시 보내지 않습니다.','Check the Gemini tab before sending again. Nothing is retried automatically.');
  const errors = {
    identity: T('처음 선택한 Google 계정을 확인할 수 없습니다. Gemini 로그인 후 같은 계정에서 다시 연결하세요.',
      'Cannot verify the selected Google account. Sign in to the same account and reconnect.'),
    thread: T('저장한 Gemini 대화를 확인할 수 없습니다. ACC에서 새 Gemini 대화로 시작할 수 있습니다.',
      'Could not verify the saved chat. You can start a fresh Gemini chat in ACC.'),
    login: T('이 탭에서 Gemini에 로그인한 뒤 확장 아이콘을 다시 누르세요.', 'Sign in to Gemini in this tab and click the extension icon again.'),
    draft: T('Gemini의 기존 초안이나 첨부파일을 정리한 뒤 다시 보내세요.', 'Clear the draft or attachments in Gemini before trying again.'),
    denied: T('질문을 거절했습니다. Gemini에 보내지 않았습니다.', 'Question declined. Nothing was sent to Gemini.'),
    unavailable: T('Gemini 로그인과 입력란을 확인하세요. 입력 내용이 남아 있을 수 있습니다.', 'Check your Gemini sign-in and input box. A draft may remain.'),
    long: T('답변이 너무 깁니다. 필요한 부분을 직접 복사하세요.', 'The reply is too long. Copy the relevant section manually.'),
    occupied: T('이 대화가 이미 연결되어 있거나 연결 수가 가득 찼습니다.', 'This chat is already connected or all slots are in use.'),
    offline: T('ACC 로그인과 선택한 두 탭을 확인하고 Gemini에서 확장 아이콘을 다시 누르세요.', 'Check your ACC sign-in and both tabs, then click the extension on Gemini again.')
  };
  const descriptions={
    find:[T('ACC 대화 찾는 중','Finding ACC conversations')],
    missing:[T('열린 ACC 대화가 없습니다','No open ACC conversation'),
      T('ACC 탭에서 확장 아이콘을 눌러 주소를 등록하고 대화를 선택한 뒤 다시 찾으세요.','Use the extension icon in a signed-in ACC tab to register its address, select a conversation and try again.')],
    choose:[T('어느 대화에 연결할까요?','Choose an ACC conversation'),
      T('Google 계정을 확인하세요. ACC에는 새 질문과 답변만 저장합니다.', 'Check the Google account on this tab. ACC saves only new questions and replies.')],
    connecting:[detail==='identity'?T('Google 계정 확인 중','Verifying the Google account'):detail==='reconnect'?T('ACC 탭을 다시 찾고 있습니다','Looking for the ACC tab again'):T('연결하는 중','Connecting')],
    ready:detail==='stopped' ? [T('전송이 중지됐습니다','Request stopped'),check] :
      hub ? [T('모든 대화에 연결됐습니다','Connected to all conversations'),accountKeep] : [T('연결됐습니다','Connected'),keep],
    saved:[T('ACC에 답변을 저장했습니다','Reply saved in ACC'),hub?accountKeep:keep],
    review:[d.agent?T('다른 모델이 보낸 질문','Question from another model'):T('다른 ACC 로그인에서 온 질문','Question from another ACC sign-in'),
      T('이 Google 계정으로 보낼 내용을 확인하세요.','Review the text before sending it with this Google account.')],
    sending:[T('Gemini 입력란 확인 중','Checking the Gemini input')],
    working:[T('Gemini 답변 기다리는 중','Waiting for Gemini'),hub?accountKeep:keep],
    approving:[T('전송 확인 중','Confirming request')],
    declining:[T('거절하는 중','Declining')],
    more:[T('ACC에서 다음 단계 확인','Continue in ACC'),T('Gemini Web에서 요청과 결과를 확인하세요.','Review the request and result in Gemini Web.')],
    error:[ended?T('연결이 종료됐습니다','Disconnected'):T('질문을 마치지 못했습니다','Question incomplete'),errors[detail] || check],
    closed:[T('연결을 끊었습니다','Disconnected'),detail==='check'?check:'']
  };
  function label(r) {
    return (r.title || T('대화','Conversation')).slice(0,100)+' · '+r.conv.slice(0,8);
  }
  const [title,text]=descriptions[state];
  $('status').textContent=title;
  $('description').textContent=text || '';
  $('choices').replaceChildren();
  const choosing=state==='choose' && d.account;
  $('scope').hidden=ended || !choosing && !(hub && ['ready','saved','error','more'].includes(state));
  for (const id of ['account','scopeInfo','restoreOption']) $(id).hidden=!choosing;
  if (mount || !choosing) {
    auto.checked=d.autoApprove===true;
    $('restoreAccount').checked=d.remember===true;
  }
  auto.disabled=changing || supported===false;
  if (supported===false) $('autoInfo').textContent=T('자동 승인을 사용하려면 ACC 서버를 업데이트하세요.','Update the ACC server to use auto-approval.');
  $('forgetThreads').hidden=!hub || ended || d.busy || !['ready','saved','error'].includes(state);
  $('forgetThreads').disabled=changing;
  if (d.forgotten) $('forgetThreads').textContent=T('대화 연결을 지웠습니다','Saved matches removed');
  $('check').hidden=state!=='review';
  $('question').textContent=previewText(d.question);
  $('retry').hidden=!['choose','missing'].includes(state);
  $('ordinary').hidden=!!active || ended;
  $('destination').hidden=!server;
  $('server').textContent=server || '';
  $('conversation').textContent=current ? label(current) : hub ? T('모든 ACC 대화','All ACC conversations') : '';
  $('end').hidden=!active || ended;
  for (const [index,r] of (d.choices || []).entries()) {
    const button=document.createElement('button');
    const name=document.createElement('span'),action=document.createElement('b');
    name.textContent=label(r); name.dir='auto';
    action.textContent=T('연결 →','Connect →');
    button.append(name,action);
    button.onclick=()=>send('choose',{index,search:d.search});
    $('choices').append(button);
  }
  $('dismiss').onclick=()=>window.close();
  for (const id of ['end','deny','approve','retry','ordinary']) $(id).onclick=()=>send(id);
  $('account').onclick=async()=>{
    const id=model.id,button=$('account');
    const options={remember:$('restoreAccount').checked,autoApprove:auto.checked,search:d.search};
    button.disabled=true;
    send('armAccount',options);
    try {
      if (await chrome.permissions.request({origins:['https://gemini.google.com/*']})) {
        if (model.id===id) send('account',options);
        return;
      }
    } catch {}
    finally {button.disabled=false;}
    if (model.id===id) send('denied',{search:d.search});
    if (model.id===id) $('description').textContent=T('계정을 연결하려면 Gemini 사이트 권한을 허용하세요.','Allow access to the Gemini site to connect this account.');
  };
  auto.onchange=()=>{
    if (!hub) return;
    auto.disabled=true;
    send('auto',{enabled:auto.checked,revision:d.revision});
  };
  $('forgetThreads').onclick=()=>{
    if (confirm(T('이 프로필과 계정의 대화 연결만 지웁니다. 실제 대화는 남습니다. 계속할까요?',
      'Remove saved matches for this profile and account? The chats themselves will stay.'))) send('forgetThreads');
  };
}
