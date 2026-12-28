'use strict';
(() => {
  function node(tag,text,parent,cls){
    const element=document.createElement(tag);
    if(text!=null)element.textContent=text;
    if(cls)element.className=cls;
    if(parent)parent.append(element);
    return element;
  }
  const labels={modified:T('수정'),added:T('추가'),deleted:T('삭제'),unknown:T('저장 제외')};
  const reasons={
    skipped:T('한쪽 시점에서 저장이 제외되어 변경 내용을 확인할 수 없습니다.'),
    large:T('128 KiB를 넘는 파일입니다. 두 시점의 크기와 SHA-256을 원문에서 확인할 수 있습니다.'),
    binary:T('바이너리 또는 UTF-8 이외의 파일입니다. 두 시점의 크기와 SHA-256을 원문에서 확인할 수 있습니다.')
  };
  const modes={unified:T('통합 보기'),split:T('나란히 보기'),source:T('원문')};
  const size=n=>n<1024?n+' B':(n/1024).toLocaleString(I18N.locale,{maximumFractionDigits:1})+' KiB';

  // Only the hunk range and the first character of each patch line are syntax.
  // Index positions once per file. Decode text and compute word highlights only
  // for the requested page, even when a single edit spans the whole file.
  const hunkHeader=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
  function indexPatch(text) {
    let starts=new Int32Array(512), length=0, splitLength=0, removed=0, added=0;
    function line(at) {
      const end=text.indexOf('\n',at);
      return text.slice(at,end<0?text.length:end);
    }
    for(let at=0;at<text.length;) {
      const pos=at, end=text.indexOf('\n',at);
      at=end<0?text.length:end+1;
      const mark=text[pos];
      if(mark==='-') removed++;
      else if(mark==='+') added++;
      else if(mark===' ' || (mark==='@' && hunkHeader.test(line(pos)))) {
        splitLength+=Math.max(removed,added)+1;
        removed=added=0;
      } else {
        // A negative offset tags the preceding code line as unterminated.
        if(mark==='\\' && length && starts[length-1]>=0 && text[starts[length-1]]!=='@')
          starts[length-1]=~starts[length-1];
        continue;
      }
      if(length===starts.length) {
        const next=new Int32Array(length*2);
        next.set(starts);starts=next;
      }
      starts[length++]=pos;
    }
    splitLength+=Math.max(removed,added);
    const offset=i=>starts[i]<0?~starts[i]:starts[i];
    const kind=i=>text[offset(i)];
    const code=i=>({kind:kind(i),text:line(offset(i)+1).replace(/\r$/,''),noNewline:starts[i]<0});
    function* rows(split) {
      let old=0,fresh=0;
      for(let i=0;i<length;) {
        if(kind(i)==='@') {
          const title=line(offset(i++)), header=hunkHeader.exec(title);
          old=Number(header[1]);fresh=Number(header[2]);
          yield {kind:'hunk',text:title};
        } else if(kind(i)===' ') {
          const row=code(i++);row.old=old++;row.fresh=fresh++;
          yield split?{left:row,right:row}:row;
        } else {
          // Pair the nth removal with the nth addition, including interleaved edits.
          let end=i,left=i,right=i;
          while(end<length && (kind(end)==='-' || kind(end)==='+')) end++;
          function take(mark) {
            if(mark==='-') {
              while(left<end && kind(left)!=='-') left++;
              return left<end?left++:-1;
            }
            while(right<end && kind(right)!=='+') right++;
            return right<end?right++:-1;
          }
          if(split) {
            for(;;) {
              const minus=take('-'),plus=take('+');
              const a=minus<0?null:code(minus),b=plus<0?null:code(plus);
              if(!a && !b) break;
              if(a) a.old=old++;
              if(b) b.fresh=fresh++;
              const pair={left:a,right:b};
              if(a && b) highlightPair(pair);
              yield pair;
            }
            i=end;
          } else {
            // A short edit fits in one page. Reuse the other half of each
            // highlighted pair without holding an unbounded block of spans.
            const start=i, paired=end-i<=200 && end-i>1 ? [] : null;
            while(i<end) {
              const at=i++, cached=paired?.[at-start], row=cached || code(at);
              if(row.kind==='-') row.old=old++;
              else row.fresh=fresh++;
              const mate=take(row.kind==='-'?'+':'-');
              if(mate>=0 && !cached) {
                const other=code(mate);
                highlightPair(row.kind==='-'?{left:row,right:other}:{left:other,right:row});
                if(paired) paired[mate-start]=other;
              }
              yield row;
            }
          }
        }
      }
    }
    return {length,splitLength,rows};
  }
  function highlightPair(pair) {
    const {left,right}=pair;
    if(left.text===right.text || Math.max(left.text.length,right.text.length)>4000)return;
    const words=s=>s.match(/[\p{L}\p{M}\p{N}_$]+|[ \t]+|[\s\S]/gu)||[];
    const a=words(left.text),b=words(right.text);
    let first=0,ae=a.length,be=b.length;
    while(first<ae && first<be && a[first]===b[first])first++;
    while(ae>first && be>first && a[ae-1]===b[be-1]){ae--;be--;}
    const width=be-first+1, height=ae-first+1;
    if(width*height>8000)return;
    const lengths=new Uint16Array(width*height);
    const ai=new Uint8Array(a.length),bi=new Uint8Array(b.length);
    ai.fill(1,first,ae);bi.fill(1,first,be);
    for(let i=height-2;i>=0;i--)for(let j=width-2;j>=0;j--){
      const k=i*width+j;
      lengths[k]=a[first+i]===b[first+j]?1+lengths[k+width+1]:Math.max(lengths[k+width],lengths[k+1]);
    }
    let i=0,j=0;
    while(i<height-1 && j<width-1){
      if(a[first+i]===b[first+j]){ai[first+i++]=0;bi[first+j++]=0;}
      else if(lengths[(i+1)*width+j]>=lengths[i*width+j+1])i++;
      else j++;
    }
    if(!first && ae===a.length && !lengths[0])return;
    function makeSpans(tokens,marks) {
      const spans=[];
      for(let i=0;i<tokens.length;i++){
        const changed=!!marks[i],prev=spans.at(-1);
        if(prev && prev.changed===changed)prev.text+=tokens[i];
        else spans.push({text:tokens[i],changed});
      }
      return spans;
    }
    left.spans=makeSpans(a,ai);right.spans=makeSpans(b,bi);
  }
  function addButton(parent,label,fn,className='sm') {
    const b=node('button',label,parent,className);
    b.type='button';b.onclick=fn;return b;
  }
  function changeCounts(parent,added,removed) {
    if (added==null || removed==null) return;
    const stats=node('span',null,parent,'diff-counts');
    stats.setAttribute('aria-label',T('{0}줄 추가, {1}줄 삭제', added, removed));
    node('span','+'+added,stats,'diff-insert-count');
    node('span','−'+removed,stats,'diff-delete-count');
  }
  function paintPatch(target,patch,split) {
    const index=typeof patch==='string'?indexPatch(patch):patch;
    if (!index.length) { node('p',T('바뀐 텍스트 줄이 없습니다.'),target,'diff-message');return; }
    const rows=index.rows(split), count=split?index.splitLength:index.length, cols=split?6:4;
    const scroller=node('div',null,target,'patch-scroll'), table=node('table',null,scroller,'patch-table');
    table.setAttribute('aria-label',split?T('변경 전과 변경 후 나란히 보기'):T('변경 전과 변경 후 합쳐 보기'));
    const colgroup=node('colgroup',null,table);
    for (const cls of split?['number','marker','code','number','marker','code']:['number','number','marker','code']) node('col',null,colgroup,cls);
    const head=node('tr',null,node('thead',null,table));
    function heading(label,span) {const th=node('th',label,head);th.colSpan=span;th.scope=span===1?'col':'colgroup';}
    if (split) {heading(T('변경 전'),3);heading(T('변경 후'),3);}
    else {heading(T('이전'),1);heading(T('이후'),1);heading(T('코드'),2);}
    const body=node('tbody',null,table);
    function cell(tr,text,cls){return node('td',text,tr,cls);}
    function content(tr,row,style) {
      cell(tr,row?.kind?.trim()||'',style+' sign');
      const td=cell(tr,null,style+' code');
      if (!row) return;
      const line=node('span',null,td,'line-text');
      if(row.spans) {
        for(const span of row.spans){
          if(span.changed)node('mark',span.text,line);else line.append(span.text);
        }
      } else line.textContent=row.text;
      if (row.noNewline) node('span',T('파일 끝 개행 없음'),td,'end-note');
    }
    const style=row=>!row?'pad':row.kind==='+'?'insert':row.kind==='-'?'delete':'context';
    let cursor=0;
    const more=addButton(target,'',renderMore,'sm patch-more');
    function renderMore() {
      const batch=document.createDocumentFragment(),end=Math.min(count,cursor+200);
      for (;cursor<end;cursor++) {
        const row=rows.next().value,tr=node('tr',null,batch);
        if(row.kind==='hunk') {
          const td=cell(tr,row.text,'hunk');td.colSpan=cols;continue;
        }
        if (split) {
          for (const [side,num] of [[row.left,'old'],[row.right,'fresh']]) {
            const s=style(side);cell(tr,side?.[num],s+' line-num');content(tr,side,s);
          }
        } else {
          const s=style(row);
          cell(tr,row.old,s+' line-num');cell(tr,row.fresh,s+' line-num');content(tr,row,s);
        }
      }
      body.append(batch);more.hidden=cursor>=count;
      if(!more.hidden)more.textContent=T('다음 {0}행 보기', Math.min(200,count-cursor));
    }
    renderMore();
  }
  function paintSource(parent,data,leftLabel) {
    const pair=node('div',null,parent,'diff source-pair');
    for (const [s,label] of [['before',leftLabel],['after',T('이 작업 종료')]]) {
      const f=data[s],col=node('div',null,pair);
      node('strong',label,col);
      if(f.format==='absent') {node('p',T('파일 없음'),col,'diff-message');continue;}
      if(f.format==='skipped') {node('p',T('저장 제외'),col,'diff-message');continue;}
      node('p',size(f.bytes)+(f.eol?' · '+f.eol:'')+(f.bom?' · UTF-8 BOM':''),col,'diff-message');
      if(f.format==='text') {
        if(f.text==='')node('p',T('빈 파일'),col,'diff-message');else node('pre',f.text,col);
      } else {
        node('p','SHA-256',col,'diff-message');node('pre',f.sha256,col);
      }
    }
  }
  function formatLabel(side) {
    if(side.format!=='text')return '';
    return [side.eol||T('줄바꿈 없음'),side.bom?'UTF-8 BOM':''].filter(Boolean).join(' · ');
  }
  function mount(host,record) {
    const top=node('div',null,host,'diff-heading');
    const heading=node('h2',T('코드 변경'),top);
    const agent=record.initial.agent;
    node('span',T('{0} 턴', (names[agent]||agent)),heading,'tag '+agent);
    const selector=node('label',null,top,'diff-base');
    node('span',T('비교 기준'),selector);
    const base=node('select',null,selector);
    node('option',T('이 작업 시작 → 종료'),base).value='start';
    if(record.parent)node('option',T('부모 작업 종료 → 이 작업 종료'),base).value='parent';
    base.disabled=!record.parent;
    const filterLabel=node('label',null,top,'diff-base');
    node('span',T('편집 도구 기록'),filterLabel);
    const editor=node('select',null,filterLabel);
    filterLabel.hidden=true;
    const notices=node('div',null,host);notices.setAttribute('aria-live','polite');
    const picker=node('div',null,host);
    const preview=node('div',null,host);
    let listSeq=0,fileSeq=0,mode='unified';
    try { if (localStorage.getItem('agentchat.diff-layout')==='split' && !matchMedia('(max-width:640px)').matches)mode='split'; } catch {}
    const url=(view,extra={})=>'/api/work-versions/'+record.id+'/diff?'+new URLSearchParams({view,base:base.value,...extra});
    const leftLabel=()=>base.value==='parent'?T('부모 작업 종료'):T('이 작업 시작');
    async function chooseFile(entry,b,list) {
      const stamp=++fileSeq;
      for (const item of list.querySelectorAll('button')) item.setAttribute('aria-pressed',String(item===b));
      preview.replaceChildren();
      const wrapper=node('section',null,preview,'patch-file');
      const bar=node('div',null,wrapper,'patch-bar'),title=node('div',null,bar,'patch-title');
      node('strong',entry.file,title).dir='auto';changeCounts(title,entry.added,entry.removed);
      const switches=node('div',null,bar,'diff-switches');
      switches.setAttribute('role','group');switches.setAttribute('aria-label',T('코드 표시 방법'));
      const body=node('div',null,wrapper,'patch-body');
      const loaded=new Map();
      let draw=0,patchIndex;
      function fetchFile(view) {
        if (!loaded.has(view))loaded.set(view,api(url(view,{path:entry.file})).catch(e=>{loaded.delete(view);throw e;}));
        return loaded.get(view);
      }
      async function layout(next) {
        const seq=++draw;
        for(const btn of switches.children)btn.setAttribute('aria-pressed',String(btn.dataset.mode===next));
        body.replaceChildren();const progress=node('p',T('파일을 읽는 중…'),body,'diff-message');
        progress.setAttribute('role','status');
        try {
          const raw=next==='source', data=await fetchFile(raw?'source':'patch');
          if(stamp!==fileSeq || seq!==draw || !host.isConnected)return;
          body.replaceChildren();
          if(raw){paintSource(body,data,leftLabel());return;}
          if(data.reason){node('p',reasons[data.reason],body,'diff-message');return;}
          const a=formatLabel(data.before),z=formatLabel(data.after);
          if(a && z && a!==z)node('p',a+' → '+z,body,'diff-message');
          if(data.patch==='' && data.change!=='modified'){
            node('p',data.change==='added'?T('빈 파일이 추가되었습니다.'):T('빈 파일이 삭제되었습니다.'),body,'diff-message');
          }else paintPatch(body,patchIndex ||= indexPatch(data.patch),next==='split');
        } catch(e) {
          if(stamp===fileSeq && seq===draw && host.isConnected){progress.textContent=e.message;addButton(body,T('다시 시도'),()=>layout(next));}
        }
      }
      for(const [key,label] of Object.entries(modes)){
        const btn=addButton(switches,label,()=>{
          mode=key;
          if(key!=='source')try{localStorage.setItem('agentchat.diff-layout',key);}catch{}
          layout(key);
        });
        btn.dataset.mode=key;
      }
      await layout(mode);
    }
    async function loadPage(offset=0) {
      const seq=++listSeq;++fileSeq;
      notices.replaceChildren();picker.replaceChildren();preview.replaceChildren();
      const wait=node('p',T('변경 파일을 읽는 중…'),notices,'diff-message');
      try {
        const page=await api(url('list',{offset,editor:editor.value}));
        if(seq!==listSeq || !host.isConnected)return;
        notices.replaceChildren();
        const selected=editor.value,counts=page.editorCounts||{};
        editor.replaceChildren();
        node('option',T('전체 파일'),editor).value='';
        for(const [key,amount] of Object.entries(counts)){
          const label=key==='unreported'?T('기록 없음'):names[key]||key;
          node('option',label+' ('+amount+')',editor).value=key;
        }
        editor.value=Object.hasOwn(counts,selected)?selected:'';
        filterLabel.hidden=!Object.keys(counts).some(key=>key!=='unreported');
        if(page.partial)node('p',T('저장 제외 항목이 있어 확인 가능한 파일만 비교합니다.'),notices,'warn');
        if(page.warning)node('p',page.warning,notices,'warn');
        if(!page.total){node('p',selected?T('이 조건에 맞는 파일이 없습니다.'):T('두 시점에 저장된 파일 내용이 같습니다.'),picker,'diff-message');return;}
        const header=node('div',null,picker,'diff-list-heading');
        node('strong',T('변경 파일 {0}개', page.total),header);
        if(page.total>page.pageSize){
          const pages=node('div',null,header,'diff-pages');
          const prev=addButton(pages,T('이전'),()=>loadPage(Math.max(0,offset-page.pageSize)));prev.disabled=offset===0;
          node('span',(offset+1)+'–'+(offset+page.files.length),pages);
          const next=addButton(pages,T('다음'),()=>loadPage(offset+page.pageSize));next.disabled=offset+page.files.length>=page.total;
        }
        const list=node('div',null,picker,'diff-files');list.setAttribute('role','group');list.setAttribute('aria-label',T('변경 파일'));
        for(const entry of page.files){
          const b=addButton(list,'',()=>chooseFile(entry,b,list),'diff-file');
          node('span',labels[entry.change],b,'file-status '+entry.change);
          node('span',entry.file,b,'file-path').dir='auto';
          if(entry.editors){
            const evidence=node('span',null,b,'diff-editors');
            if(!entry.editors.length)node('span',T('도구 기록 없음'),evidence,'diff-format');
            for(const key of entry.editors)node('span',names[key]||key,evidence,'tag '+key);
            evidence.title=T('이 파일에 성공한 편집 도구를 보고한 모델');
          }
          if(entry.reason)node('span',({binary:T('바이너리'),large:T('대형 파일'),skipped:T('비교 불가')})[entry.reason],b,'diff-format');
          else changeCounts(b,entry.added,entry.removed);
        }
        await chooseFile(page.files[0],list.firstElementChild,list);
      } catch(e) {
        if(seq===listSeq && host.isConnected) {
          notices.replaceChildren(wait);wait.textContent=e.message;
          addButton(notices,T('다시 시도'),()=>loadPage(offset));
        }
      }
    }
    base.onchange=()=>{editor.value='';filterLabel.hidden=true;loadPage();};
    editor.onchange=()=>loadPage();
    loadPage();
  }
  window.WorkCodeDiff={mount,paintPatch};
})();
