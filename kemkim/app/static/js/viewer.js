(function () {
  'use strict';

  function parseProjectId() {
    var m = location.pathname.match(/^\/viewer\/([^\/]+)\/?$/);
    return m ? decodeURIComponent(m[1]) : null;
  }
  var projectId = parseProjectId();
  var LAST_PROJECT_KEY = 'kv_last_project'; // 마지막으로 열었던 프로젝트 — 사이트를 새로 열 때 자동 선택

  var currentMeta = null;
  var graph = null;             // /api/projects/{id}/graph 응답: metadata,dov,dod,final_signal,filtered_words,periods,trace
  var currentPlotTab = 'dov';   // 'dov' | 'dod'
  var interpretationsList = [];
  var interpretationJobs = [];
  var interpretationPoll = null;
  var interpretationRequest = 0;
  var observedSignalJob = null;
  var hasSource = false;
  var searchQuery = '';

  // 체크한 단어는 화면에서 바로 숨겨지며, 저장용 조정 창에도 표시 상태를 넘긴다.
  // 기본값은 전체 표시(hiddenWords 비어있음). 해석(interpret)의 검색 키워드는 이것과
  // 완전히 별개인 interpretKeywords로 관리한다(끄기=제외, 해석=검색이라 의미가 반대).
  var hiddenWords = {};
  var groupVisible = { strong_signal: true, weak_signal: true, latent_signal: true, well_known_signal: true };
  var currentDetailWord = null;

  var interpretKeywords = {};
  var interpKwSearchQuery = '';
  var currentInterpretation = null;

  var SIGNAL_KEYS = ['strong_signal', 'weak_signal', 'latent_signal', 'well_known_signal'];
  var SIGNAL_LABEL = { strong_signal: '강한 신호', weak_signal: '약한 신호', latent_signal: '잠재 신호', well_known_signal: '알려진 신호' };

  // ---------------------------------------------------------------
  // 공통 유틸
  // ---------------------------------------------------------------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  function escAttr(s) { return esc(s).replace(/"/g, '&quot;'); }
  function cssVar(name) { return getComputedStyle(document.body).getPropertyValue(name).trim(); }

  // 응답 본문을 JSON으로 읽는다. 프록시(nginx 등)가 오류 시 HTML 페이지를 돌려주면
  // res.json()이 "Unexpected token '<'"로 깨지므로, 먼저 텍스트로 받아 사람이 읽을 수 있는 오류로 바꾼다.
  function readJson(res) {
    return res.text().then(function (text) {
      var body = null;
      try { body = text ? JSON.parse(text) : {}; } catch (e) { body = null; }
      if (body === null) {
        var msg = (res.status === 504 || res.status === 524)
          ? '서버 응답이 너무 오래 걸려 중간에서 끊겼습니다 (HTTP ' + res.status + '). 잠시 후 다시 시도해 주시기 바랍니다.'
          : '서버가 올바르지 않은 응답을 보냈습니다 (HTTP ' + res.status + ').';
        throw new Error(msg);
      }
      if (!res.ok) {
        var d = body.detail;
        throw new Error(typeof d === 'string' ? d : (d ? JSON.stringify(d) : (res.statusText || ('HTTP ' + res.status))));
      }
      return body;
    });
  }

  // 네트워크 단절 등으로 fetch 자체가 실패하면 브라우저 영문 문구(Failed to fetch) 대신 안내 문구를 쓴다.
  var NET_ERR_MSG = '서버에 연결하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주시기 바랍니다.';
  function netFetch(path, opts) {
    return fetch(path, opts).catch(function () { throw new Error(NET_ERR_MSG); });
  }

  function api(path) {
    return netFetch(path).then(readJson);
  }

  function railApi(path, opts) {
    return netFetch(path, opts).then(function (res) {
      if (res.status === 401) { location.href = KNPU.loginUrl(); return Promise.reject(new Error('unauthorized')); }
      return readJson(res);
    });
  }

  function postJson(path, obj) {
    return railApi(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(obj),
    });
  }

  // fetch()는 업로드 진행률을 알려주지 않으므로, 진행률 표시가 필요한 업로드는 XHR로 보낸다.
  function uploadWithProgress(path, formData, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', path);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(Math.round(e.loaded / e.total * 100));
      };
      xhr.onload = function () {
        if (xhr.status === 401) { location.href = KNPU.loginUrl(); return; }
        var body = {};
        try { body = JSON.parse(xhr.responseText); } catch (e) { /* noop */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new Error(body.detail || xhr.statusText || ('HTTP ' + xhr.status)));
      };
      xhr.onerror = function () { reject(new Error('네트워크 오류로 업로드에 실패했습니다.')); };
      xhr.send(formData);
    });
  }

  function toast(msg) {
    var t = document.getElementById('__toast');
    if (!t) {
      t = document.createElement('div'); t.id = '__toast';
      t.style.cssText = 'position:fixed;bottom:24px;left:calc(50% - 168px);transform:translateX(-50%);background:rgba(27,38,52,.96);color:#fff;padding:10px 18px;border-radius:10px;font-size:13px;z-index:99;box-shadow:0 6px 20px rgba(0,0,0,.35);transition:opacity .3s;pointer-events:none;opacity:0';
      document.body.appendChild(t);
    }
    // 그래프 영역(#plotWrap) 가운데에 띄운다 — 좁은 화면에서 왼쪽으로 밀려 잘리지 않게
    var wrapEl = document.getElementById('plotWrap');
    var wr = wrapEl ? wrapEl.getBoundingClientRect() : null;
    t.style.left = (wr && wr.width > 0 ? Math.round(wr.left + wr.width / 2) : Math.round(window.innerWidth / 2)) + 'px';
    t.style.maxWidth = 'calc(calc(100vw / var(--ui-zoom, 1)) - 32px)';
    t.innerText = msg; t.style.opacity = '1';
    // 긴 안내(오류 문구 등)는 읽을 시간을 더 준다
    var ms = Math.min(6000, 1500 + String(msg || '').length * 45);
    clearTimeout(t.__tm); t.__tm = setTimeout(function () { t.style.opacity = '0'; }, ms);
  }

  function fmtAnalyzedAt(iso) {
    try {
      var d = new Date(iso);
      return d.getFullYear() + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0')
        + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    } catch (e) { return iso; }
  }

  // ---------------------------------------------------------------
  // 프로젝트 로드
  // ---------------------------------------------------------------
  function resetViewState() {
    hiddenWords = {};
    groupVisible = { strong_signal: true, weak_signal: true, latent_signal: true, well_known_signal: true };
    searchQuery = '';
    document.getElementById('search').value = '';
    currentDetailWord = null;
    interpretKeywords = {};
    interpKwSearchQuery = '';
    document.getElementById('interpKwSearch').value = '';
    currentInterpretation = null;
    observedSignalJob = null;
    signalBusy = false;
    interpretationJobs = [];
    interpretationsList = [];
    clearTimeout(interpretationPoll);
    ++interpretationRequest;
    document.getElementById('interpretResult').innerHTML = '';
  }

  function loadProject(id) {
    document.getElementById('loading').classList.remove('hide');
    return Promise.all([
      api('/api/projects/' + id + '/meta'),
      api('/api/projects/' + id + '/graph'),
    ]).then(function (res) {
      var meta = res[0], g = res[1];
      currentMeta = meta;
      graph = g;
      hasSource = !!meta.has_source;
      resetViewState();

      document.getElementById('projectName').textContent = meta.name || 'KEMKIM Analyzer';
      document.title = (meta.name || 'KEMKIM Analyzer') + ' · KEMKIM Analyzer';
      document.getElementById('emptyProject').hidden = true;
      highlightActiveRailItem();
      localStorage.setItem(LAST_PROJECT_KEY, id);
      renderAnalysisOptions(meta.analysis_options);
      renderFilteredWords();
      updateSourceStatusUI();
      fillSignalWordList();
      loadInterpretations();

      currentPlotTab = 'dov';
      document.getElementById('tabKem').classList.add('active');
      document.getElementById('tabKim').classList.remove('active');
      resetZoomState();
      buildPlotSkeleton();
      applyTransform();
      applyVisibility();
      renderGroupLegend();
      renderWordList();
      renderInterpretKeywordPicker();
      updateWordBadge();
      resetDetail();
      document.getElementById('loading').classList.add('hide');
    }).catch(function (err) {
      document.getElementById('loading').innerHTML =
        '<div style="color:#e08a52;font-weight:700">불러오기 실패</div><div>' + esc(err.message) + '</div>';
    });
  }

  function switchPlotTab(tab) {
    if (!graph) return;
    currentPlotTab = tab;
    document.getElementById('tabKem').classList.toggle('active', tab === 'dov');
    document.getElementById('tabKim').classList.toggle('active', tab === 'dod');
    resetZoomState();
    buildPlotSkeleton();
    applyTransform();
    applyVisibility();
    renderGroupLegend();
    renderWordList();
    renderInterpretKeywordPicker();
    updateWordBadge();
    if (currentDetailWord && graph[currentPlotTab].coordinates[currentDetailWord]) {
      showDetail(currentDetailWord);
    } else {
      resetDetail();
    }
  }

  function analysisOptionsStatsHtml(opt) {
    if (!opt) return '';
    var labels = {
      csv_name: '분석 데이터', analyzed_at: '분석 시각', start_date: '분석 시작일', end_date: '분석 종료일',
      period: '분석 기간 단위', topword: '상위 단어 개수', weight: '계산 가중치',
      filter_option: '비일관 단어 필터링', trace_standard: '추적 기준', ani_option: '애니메이션',
      split_option: '분할 기준', split_custom: '분할 상위%',
    };
    var html = '';
    Object.keys(labels).forEach(function (k) {
      var v = opt[k];
      if (v === null || v === undefined || v === '') return;
      html += '<div class="stat"><span>' + esc(labels[k]) + '</span><span>' + esc(v) + '</span></div>';
    });
    return html;
  }

  function renderAnalysisOptions(opt) {
    var section = document.getElementById('optionsSection');
    var body = document.getElementById('analysisOptions');
    var html = analysisOptionsStatsHtml(opt);
    if (!html) { section.hidden = true; body.innerHTML = ''; return; }
    section.hidden = false;
    body.innerHTML = html;
  }

  function renderFilteredWords() {
    var section = document.getElementById('filteredSection');
    var box = document.getElementById('filteredWords');
    var words = (graph && graph.filtered_words) || [];
    document.getElementById('filteredCount').textContent = words.length;
    if (!words.length) { section.hidden = true; box.innerHTML = ''; return; }
    section.hidden = false;
    box.innerHTML = words.map(function (w) {
      return '<span class="signal-chip" style="cursor:default">' + esc(w) + '</span>';
    }).join('');
  }

  function showProjectProperties(p) {
    document.getElementById('propsTitle').textContent = p.name + ' · 속성';
    var html = '';
    html += '<div class="stat"><span>이름</span><span>' + esc(p.name) + '</span></div>';
    html += '<div class="stat"><span>생성일</span><span>' + esc(fmtAnalyzedAt(p.created_at)) + '</span></div>';
    if (p.updated_at && p.updated_at !== p.created_at) {
      html += '<div class="stat"><span>수정일</span><span>' + esc(fmtAnalyzedAt(p.updated_at)) + '</span></div>';
    }
    var s = p.summary || {};
    if (s.dov_words != null) html += '<div class="stat"><span>KEM 단어 수</span><span>' + s.dov_words + '</span></div>';
    if (s.dod_words != null) html += '<div class="stat"><span>KIM 단어 수</span><span>' + s.dod_words + '</span></div>';
    if (s.strong_signal != null) html += '<div class="stat"><span>핵심 신호어</span><span>' + s.strong_signal + '</span></div>';
    html += '<div class="stat"><span>해석 결과 개수</span><span>' + ((p.interpretations || []).length) + '</span></div>';
    html += analysisOptionsStatsHtml(p.analysis_options) || '<div class="empty">저장된 분석 설정이 없습니다</div>';
    document.getElementById('propsBody').innerHTML = html;
    closeMobileDrawers();
    document.getElementById('propsModal').hidden = false;
  }

  // ---------------------------------------------------------------
  // 왼쪽 프로젝트 레일
  // ---------------------------------------------------------------
  var railProjects = [];
  var PALETTE_LIGHT = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#4a3aa7', '#e34948'];
  var PALETTE_DARK = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];
  function isDarkMode() { return document.documentElement.getAttribute('data-ui-theme-mode') === 'dark'; }
  function railDotColor(i) {
    var pal = isDarkMode() ? PALETTE_DARK : PALETTE_LIGHT;
    return pal[((i % pal.length) + pal.length) % pal.length];
  }
  function railInitial(name) { return (name || '?').trim().charAt(0).toUpperCase(); }

  var ADMIN_ALL_KEY = 'kv_admin_all_projects';
  var isAdmin = false;

  function loadMe() {
    return KNPU.me().then(function (me) {
      if (!me) return;
      document.getElementById('railUserName').textContent = me.name || '';
      document.getElementById('railUserName').title = me.name || '';
      isAdmin = me.role === 'admin';
      var toggleEl = document.getElementById('railAdminAllToggle');
      var chk = document.getElementById('railAdminAllChk');
      toggleEl.hidden = !isAdmin;
      if (isAdmin) {
        chk.checked = localStorage.getItem(ADMIN_ALL_KEY) === '1';
        chk.addEventListener('change', function () {
          localStorage.setItem(ADMIN_ALL_KEY, chk.checked ? '1' : '0');
          loadRailProjects();
        });
      }
    }).catch(function () { });
  }

  var railFolders = [];
  var COLLAPSED_FOLDERS_KEY = 'kv_collapsed_folders';
  var collapsedFolders = (function () {
    try { return new Set(JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY) || '[]')); }
    catch (e) { return new Set(); }
  })();
  var expandedAdminUsers = new Set(); // 관리자 "모든 사용자 보기" 그룹 펼침 상태 — 새로고침 전까지만 유지

  function isAdminAllMode() { return isAdmin && localStorage.getItem(ADMIN_ALL_KEY) === '1'; }

  function loadRailProjects() {
    var showAll = isAdminAllMode();
    var qs = showAll ? '?all=true' : '';
    return Promise.all([
      railApi('/api/projects' + qs),
      railApi('/api/folders' + qs).catch(function () { return { folders: [] }; }),
    ]).then(function (results) {
      railProjects = results[0].projects || [];
      railFolders = results[1].folders || [];
      renderRail();
    }).catch(function (err) {
      if (err.message !== 'unauthorized') toast('프로젝트 목록을 불러오지 못했습니다.');
    });
  }

  var railColorCounter = 0;

  // 사이드바 항목 제목·부제 — 크롤링 DB 이름이면 키워드·플랫폼·기간으로 나눠 보여 준다(knpu.js)
  function railLabel(name) {
    return (window.KNPU && KNPU.projectLabel) ? KNPU.projectLabel(name) : { title: name, sub: '' };
  }

  function buildProjectItem(p, interactive) {
    var idx = railColorCounter++;
    var item = document.createElement('div');
    item.className = 'rail-item' + (p.project_id === projectId ? ' active' : '');
    item.setAttribute('data-id', p.project_id);
    item.title = p.name;
    var s = p.summary || {};
    var sigMeta = s.strong_signal != null ? '핵심 신호어 ' + s.strong_signal + '개' : '';
    var label = railLabel(p.name);
    var badge = '';
    var meta = [sigMeta, label.sub, p.owner_name].filter(Boolean).join(' · ');
    var actionsHtml = !interactive ? '' :
      '<span class="ri-actions">'
      + '<button class="ri-btn" data-act="props" title="속성">ℹ</button>'
      + '<button class="ri-btn" data-act="move" title="폴더로 이동">📁</button>'
      + '<button class="ri-btn" data-act="rename" title="이름 변경">✎</button>'
      + '<button class="ri-btn danger" data-act="delete" title="삭제">🗑</button>'
      + '</span>';
    item.innerHTML =
      '<span class="ri-dot" style="background:' + railDotColor(idx) + '">' + esc(railInitial(label.title.replace(/^[^\p{L}\p{N}]+/u, ""))) + '</span>'
      + '<span class="ri-main"><span class="ri-name">' + esc(label.title) + '</span>'
      + '<span class="ri-meta">' + (badge ? '<span class="ri-badge">' + esc(badge) + '</span>' : '')
      + '<span class="ri-sub">' + esc(meta) + '</span></span></span>'
      + actionsHtml;
    item.addEventListener('click', function (e) {
      if (e.target.closest('[data-act]')) return;
      switchProject(p.project_id);
      closeMobileDrawers();
    });

    if (interactive) {
      item.addEventListener('contextmenu', function (e) {
        e.preventDefault(); e.stopPropagation();
        openRailCtxMenu(e.clientX, e.clientY, p, item);
      });
      item.querySelector('[data-act="props"]').addEventListener('click', function (e) { e.stopPropagation(); showProjectProperties(p); });
      item.querySelector('[data-act="move"]').addEventListener('click', function (e) { e.stopPropagation(); openMoveFolderMenu(e.clientX, e.clientY, p); });
      item.querySelector('[data-act="rename"]').addEventListener('click', function (e) { e.stopPropagation(); startRailRename(item, p); });
      item.querySelector('[data-act="delete"]').addEventListener('click', function (e) { e.stopPropagation(); deleteRailProject(p); });

      item.draggable = true;
      item.addEventListener('dragstart', function (e) {
        e.stopPropagation();
        e.dataTransfer.setData('text/plain', p.project_id);
        e.dataTransfer.effectAllowed = 'move';
        item.classList.add('dragging');
      });
      item.addEventListener('dragend', function () { item.classList.remove('dragging'); });
    }
    return item;
  }

  function buildFolderGroup(f, projects, interactive) {
    var group = document.createElement('div');
    group.className = 'folder-group' + (collapsedFolders.has(f.folder_id) ? ' collapsed' : '');
    group.setAttribute('data-folder-id', f.folder_id);

    var header = document.createElement('div');
    header.className = 'folder-header';
    header.innerHTML =
      '<span class="fh-chevron">▸</span>'
      + '<span class="fh-icon">📁</span>'
      + '<span class="fh-name">' + esc(f.name) + '</span>'
      + '<span class="fh-count">' + projects.length + '</span>'
      + (!interactive ? '' :
        '<span class="fh-actions">'
        + '<button class="ri-btn" data-act="folder-rename" title="이름 변경">✎</button>'
        + '<button class="ri-btn danger" data-act="folder-delete" title="삭제">🗑</button>'
        + '</span>');
    header.addEventListener('click', function (e) {
      if (e.target.closest('[data-act]')) return;
      group.classList.toggle('collapsed');
      if (group.classList.contains('collapsed')) collapsedFolders.add(f.folder_id);
      else collapsedFolders.delete(f.folder_id);
      localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(Array.from(collapsedFolders)));
    });

    var body = document.createElement('div');
    body.className = 'folder-body';
    projects.forEach(function (p) { body.appendChild(buildProjectItem(p, interactive)); });

    if (interactive) {
      header.querySelector('[data-act="folder-rename"]').addEventListener('click', function (e) { e.stopPropagation(); startFolderRename(group, f); });
      header.querySelector('[data-act="folder-delete"]').addEventListener('click', function (e) { e.stopPropagation(); deleteFolder(f); });

      [header, body].forEach(function (el) {
        el.addEventListener('dragover', function (e) {
          e.preventDefault(); e.stopPropagation();
          e.dataTransfer.dropEffect = 'move';
          header.classList.add('drag-over');
        });
        el.addEventListener('dragleave', function (e) { e.stopPropagation(); header.classList.remove('drag-over'); });
        el.addEventListener('drop', function (e) {
          e.preventDefault(); e.stopPropagation();
          header.classList.remove('drag-over');
          var pid = e.dataTransfer.getData('text/plain');
          if (pid) moveProjectToFolder(pid, f.folder_id);
        });
      });
    }

    group.appendChild(header);
    group.appendChild(body);
    return group;
  }

  // projects/folders를 폴더별로 묶어 container에 렌더링한다. interactive=false면
  // 관리자 "모든 사용자 보기"에서 다른 사용자 그룹을 읽기 전용(드래그·컨텍스트메뉴 없음)으로 보여줄 때 쓴다.
  function renderProjectTree(container, projects, folders, interactive) {
    var byFolder = {};
    folders.forEach(function (f) { byFolder[f.folder_id] = []; });
    var unfiled = [];
    projects.forEach(function (p) {
      if (p.folder_id && byFolder[p.folder_id]) byFolder[p.folder_id].push(p);
      else unfiled.push(p);
    });
    folders.forEach(function (f) {
      container.appendChild(buildFolderGroup(f, byFolder[f.folder_id], interactive));
    });
    unfiled.forEach(function (p) { container.appendChild(buildProjectItem(p, interactive)); });
  }

  function renderAdminGroupedRail(container) {
    var groups = {}; // owner_uid -> { name, projects: [] }
    railProjects.forEach(function (p) {
      var uid = p.owner_uid;
      if (!groups[uid]) groups[uid] = { name: p.owner_name || uid, projects: [] };
      groups[uid].projects.push(p);
    });
    var foldersByOwner = {};
    railFolders.forEach(function (f) {
      (foldersByOwner[f.owner_uid] = foldersByOwner[f.owner_uid] || []).push(f);
    });

    var uids = Object.keys(groups).sort(function (a, b) {
      return groups[a].name.localeCompare(groups[b].name, 'ko');
    });
    uids.forEach(function (uid) {
      var g = groups[uid];
      var userGroup = document.createElement('div');
      userGroup.className = 'user-group' + (expandedAdminUsers.has(uid) ? '' : ' collapsed');

      var header = document.createElement('div');
      header.className = 'user-header';
      header.innerHTML =
        '<span class="fh-chevron">▸</span>'
        + '<span class="uh-avatar">' + esc(railInitial(g.name)) + '</span>'
        + '<span class="uh-name">' + esc(g.name) + '</span>'
        + '<span class="fh-count">' + g.projects.length + '</span>';
      header.addEventListener('click', function () {
        userGroup.classList.toggle('collapsed');
        if (userGroup.classList.contains('collapsed')) expandedAdminUsers.delete(uid);
        else expandedAdminUsers.add(uid);
      });

      var body = document.createElement('div');
      body.className = 'user-body';
      renderProjectTree(body, g.projects, foldersByOwner[uid] || [], false);

      userGroup.appendChild(header);
      userGroup.appendChild(body);
      container.appendChild(userGroup);
    });
  }

  function renderRail() {
    var listEl = document.getElementById('railList');
    var emptyEl = document.getElementById('railEmpty');
    listEl.innerHTML = '';
    emptyEl.hidden = railProjects.length > 0;
    railColorCounter = 0;

    if (isAdminAllMode()) {
      renderAdminGroupedRail(listEl);
    } else {
      renderProjectTree(listEl, railProjects, railFolders, true);
    }
  }

  function highlightActiveRailItem() {
    document.querySelectorAll('.rail-item').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-id') === projectId);
    });
  }

  function startRailRename(item, p) {
    var nameEl = item.querySelector('.ri-name');
    var input = document.createElement('input');
    input.className = 'ri-name-input';
    input.value = p.name;
    nameEl.replaceWith(input);
    input.focus(); input.select();

    function commit() {
      var newName = input.value.trim();
      if (!newName || newName === p.name) { renderRail(); return; }
      railApi('/api/projects/' + p.project_id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName })
      }).then(function () {
        loadRailProjects();
        if (p.project_id === projectId) {
          document.getElementById('projectName').textContent = newName;
          document.title = newName + ' · KEMKIM Analyzer';
        }
      }).catch(function () { toast('이름 변경에 실패했습니다.'); renderRail(); });
    }
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') input.blur();
      if (e.key === 'Escape') { input.value = p.name; input.blur(); }
    });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
  }

  function deleteRailProject(p) {
    if (!confirm('"' + p.name + '" 프로젝트를 삭제하시겠습니까? 되돌릴 수 없습니다.')) return;
    railApi('/api/projects/' + p.project_id, { method: 'DELETE' }).then(function () {
      var wasCurrent = p.project_id === projectId;
      if (wasCurrent) localStorage.removeItem(LAST_PROJECT_KEY);
      loadRailProjects().then(function () {
        if (wasCurrent) {
          projectId = null;
          graph = null;
          history.pushState(null, '', '/viewer');
          document.getElementById('projectName').textContent = 'KEMKIM Analyzer';
          document.title = 'KEMKIM Analyzer';
          document.getElementById('emptyProject').hidden = false;
          document.getElementById('wordBadge').innerHTML = '<span class="pulse"></span>-';
          renderAnalysisOptions(null);
          document.getElementById('plot').innerHTML = '';
        }
      });
    }).catch(function () { toast('삭제에 실패했습니다.'); });
  }

  // ---------------------------------------------------------------
  // 폴더
  // ---------------------------------------------------------------
  function createFolder() {
    var name = prompt('새 폴더 이름을 입력해 주시기 바랍니다');
    if (name === null) return;
    name = name.trim();
    if (!name) return;
    postJson('/api/folders', { name: name }).then(function () {
      loadRailProjects();
    }).catch(function () { toast('폴더 생성에 실패했습니다.'); });
  }

  function startFolderRename(group, f) {
    var nameEl = group.querySelector('.fh-name');
    var input = document.createElement('input');
    input.className = 'ri-name-input';
    input.value = f.name;
    nameEl.replaceWith(input);
    input.focus(); input.select();

    function commit() {
      var newName = input.value.trim();
      if (!newName || newName === f.name) { renderRail(); return; }
      railApi('/api/folders/' + f.folder_id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName })
      }).then(function () {
        loadRailProjects();
      }).catch(function () { toast('이름 변경에 실패했습니다.'); renderRail(); });
    }
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') input.blur();
      if (e.key === 'Escape') { input.value = f.name; input.blur(); }
    });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
  }

  function deleteFolder(f) {
    if (!confirm('"' + f.name + '" 폴더를 삭제하시겠습니까?\n안에 있던 프로젝트는 삭제되지 않고 미분류로 이동합니다.')) return;
    railApi('/api/folders/' + f.folder_id, { method: 'DELETE' }).then(function () {
      collapsedFolders.delete(f.folder_id);
      loadRailProjects();
    }).catch(function () { toast('폴더 삭제에 실패했습니다.'); });
  }

  function moveProjectToFolder(projectIdToMove, folderId) {
    railApi('/api/projects/' + projectIdToMove + '/folder', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder_id: folderId || null })
    }).then(function () {
      loadRailProjects();
    }).catch(function () { toast('폴더 이동에 실패했습니다.'); });
  }

  function closeMoveFolderMenu() { document.getElementById('moveFolderMenu').hidden = true; }

  function openMoveFolderMenu(x, y, p) {
    var menu = document.getElementById('moveFolderMenu');
    var html = '<button class="ctx-item" data-folder="">📄 미분류</button>';
    if (railFolders.length) {
      html += '<div class="ctx-sep"></div>';
      html += railFolders.map(function (f) {
        return '<button class="ctx-item" data-folder="' + esc(f.folder_id) + '">📁 ' + esc(f.name) + '</button>';
      }).join('');
    }
    menu.innerHTML = html;
    menu.hidden = false; menu.style.left = '-9999px'; menu.style.top = '-9999px';
    var pad = 8, mw = menu.offsetWidth, mh = menu.offsetHeight;
    var left = Math.max(pad, Math.min(x, window.innerWidth - mw - pad));
    var top = Math.max(pad, Math.min(y, window.innerHeight - mh - pad));
    menu.style.left = left + 'px'; menu.style.top = top + 'px';

    menu.querySelectorAll('[data-folder]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeMoveFolderMenu();
        moveProjectToFolder(p.project_id, btn.getAttribute('data-folder') || null);
      });
    });
  }

  function switchProject(id, replace) {
    if (!id || id === projectId) return;
    projectId = id;
    if (replace) history.replaceState(null, '', '/viewer/' + encodeURIComponent(id));
    else history.pushState(null, '', '/viewer/' + encodeURIComponent(id));
    highlightActiveRailItem();
    loadProject(id);
  }

  // ---------------------------------------------------------------
  // 업로드 모달 : zip 업로드 / 토큰 CSV 새 분석
  // ---------------------------------------------------------------
  function setModalStatus(msg, cls) {
    var el = document.getElementById('modalStatus');
    el.textContent = msg || '';
    el.className = 'modal-status' + (cls ? ' ' + cls : '');
  }

  function switchModalTab(tab) {
    document.getElementById('tabBtnZip').classList.toggle('active', tab === 'zip');
    document.getElementById('tabBtnAnalyze').classList.toggle('active', tab === 'analyze');
    document.getElementById('tabBtnCrawl').classList.toggle('active', tab === 'crawl');
    document.getElementById('tabZip').classList.toggle('active', tab === 'zip');
    document.getElementById('tabAnalyze').classList.toggle('active', tab === 'analyze');
    document.getElementById('tabCrawl').classList.toggle('active', tab === 'crawl');
    document.querySelector('#uploadModal .modal-card').classList.toggle('wide', tab === 'crawl');
    if (tab === 'crawl') loadCrawlDbList('');
  }

  var zipStage = null;
  var analyzeStage = null;
  var crawlAnalyzeStage = null;

  function resetUploadModalState() {
    zipStage = null;
    analyzeStage = null;
    crawlAnalyzeStage = null;
    setModalStatus('');
    document.getElementById('zipProgress').hidden = true;
    document.getElementById('zipConfirm').hidden = true;
    document.getElementById('analyzeStatus').textContent = '';
    document.getElementById('analyzeProgress').hidden = true;
    document.getElementById('analyzeForm').hidden = true;
    document.getElementById('analyzeFileLabel').textContent = '토큰화된 CSV 파일을 선택해 주시기 바랍니다';
    document.getElementById('crawlStatus').textContent = '';
    document.getElementById('crawlProgress').hidden = true;
    document.getElementById('crawlAnalyzeForm').hidden = true;
    document.getElementById('crawlDbStep').hidden = false;
    document.getElementById('crawlFileStep').hidden = true;
    document.getElementById('crawlDbSearch').value = '';
  }

  function openUploadModal() {
    closeMobileDrawers();
    document.getElementById('uploadModal').hidden = false;
    resetUploadModalState();
    switchModalTab('zip');
  }
  function closeUploadModal() { document.getElementById('uploadModal').hidden = true; }

  function uploadToRail(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) { setModalStatus('zip 파일만 업로드할 수 있습니다.', 'err'); return; }
    setModalStatus('');
    document.getElementById('zipConfirm').hidden = true;
    var progEl = document.getElementById('zipProgress');
    var fillEl = document.getElementById('zipProgressFill');
    var labelEl = document.getElementById('zipProgressLabel');
    progEl.hidden = false; fillEl.style.width = '0%'; labelEl.textContent = '업로드 중... 0%';

    var fd = new FormData();
    fd.append('file', file);
    uploadWithProgress('/api/projects/upload-zip', fd, function (pct) {
      fillEl.style.width = pct + '%'; labelEl.textContent = '업로드 중... ' + pct + '%';
    }).then(function (res) {
      progEl.hidden = true;
      zipStage = res.stage_id;
      document.getElementById('zipProjectName').value = res.suggested_name || '';
      document.getElementById('zipConfirm').hidden = false;
    }).catch(function (err) { progEl.hidden = true; setModalStatus(err.message || String(err), 'err'); });
  }

  function confirmZipProject() {
    if (!zipStage) return;
    var name = document.getElementById('zipProjectName').value.trim();
    setModalStatus('프로젝트 생성 중...');
    postJson('/api/projects/finalize-zip', { stage_id: zipStage, name: name }).then(function (project) {
      setModalStatus('완료!', 'ok');
      zipStage = null;
      loadRailProjects();
      switchProject(project.project_id);
      setTimeout(closeUploadModal, 400);
    }).catch(function (err) { setModalStatus(err.message || String(err), 'err'); });
  }

  function onAnalyzeFileSelected(file) {
    var statusEl = document.getElementById('analyzeStatus');
    statusEl.textContent = '';
    if (!file) return;
    if (!/\.csv$/i.test(file.name)) { statusEl.textContent = 'CSV 파일만 업로드할 수 있습니다.'; return; }
    document.getElementById('analyzeForm').hidden = true;
    document.getElementById('analyzeFileLabel').textContent = file.name;

    var progEl = document.getElementById('analyzeProgress');
    var fillEl = document.getElementById('analyzeProgressFill');
    var labelEl = document.getElementById('analyzeProgressLabel');
    progEl.hidden = false; fillEl.style.width = '0%'; labelEl.textContent = '업로드 중... 0%';

    var fd = new FormData();
    fd.append('file', file);
    uploadWithProgress('/api/projects/analyze/upload', fd, function (pct) {
      fillEl.style.width = pct + '%'; labelEl.textContent = '업로드 중... ' + pct + '%';
    }).then(function (res) {
      progEl.hidden = true;
      analyzeStage = res.stage_id;
      document.getElementById('analyzeProjectName').value = res.suggested_name || '';
      if (res.suggested_start_date) document.getElementById('optStartDate').value = res.suggested_start_date;
      if (res.suggested_end_date) document.getElementById('optEndDate').value = res.suggested_end_date;
      document.getElementById('analyzeForm').hidden = false;
    }).catch(function (err) { progEl.hidden = true; statusEl.textContent = err.message || String(err); });
  }

  function startAnalyze() {
    if (!analyzeStage) return;
    var statusEl = document.getElementById('analyzeStatus');
    var sd = document.getElementById('optStartDate').value;
    var ed = document.getElementById('optEndDate').value;
    if (!sd || !ed) { statusEl.textContent = '분석 시작일/종료일을 선택해 주시기 바랍니다.'; return; }
    var splitOption = document.getElementById('optSplit').value;
    var option = {
      startdate: sd.replace(/-/g, ''),
      enddate: ed.replace(/-/g, ''),
      period: document.getElementById('optPeriod').value,
      weight: parseFloat(document.getElementById('optWeight').value) || 0.1,
      topword: parseInt(document.getElementById('optTopword').value, 10) || 500,
      graph_wordcnt: parseInt(document.getElementById('optGraphWordcnt').value, 10) || 10,
      split_option: splitOption,
      split_custom: splitOption.indexOf('직접') === 0 ? String(parseInt(document.getElementById('optSplitCustom').value, 10) || 10) : null,
      trace_standard: document.getElementById('optTraceStandard').value,
      filter_option: document.getElementById('optFilter').checked,
      ani_option: document.getElementById('optAni').checked,
    };
    var name = document.getElementById('analyzeProjectName').value.trim();
    var btn = document.getElementById('btnStartAnalyze');
    var schedErr = scheduleError('upload');
    if (schedErr) { statusEl.textContent = schedErr; return; }
    statusEl.textContent = ''; btn.disabled = true;
    postJson('/api/projects/analyze/start', withSchedule({ stage_id: analyzeStage, name: name, option: option }, 'upload')).then(function (res) {
      btn.disabled = false;
      analyzeStage = null;
      closeUploadModal();
      afterSubmit('upload', res);
    }).catch(function (err) { btn.disabled = false; statusEl.textContent = err.message || String(err); });
  }

  // ---------------------------------------------------------------
  // 크롤링 DB에서 선택 (이 서버 자신의 API를 통해 크롤러와 서버 간 통신 — CORS 불필요)
  // ---------------------------------------------------------------
  var CRAWL_OBJECTS = { 1: 'Naver News', 2: 'Naver Blog', 3: 'Naver Cafe', 4: 'YouTube', 5: 'ChinaDaily', 6: 'ChinaSina' };
  function formatCrawlDate(d) { if (!d || d.length !== 8) return d || '-'; return d.slice(0, 4) + '.' + d.slice(4, 6) + '.' + d.slice(6, 8); }
  function formatCrawlSize(bytes) {
    if (!bytes) return '-';
    if (bytes > 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024).toFixed(1) + ' KB';
  }

  var crawlDbSearchTimer = null;
  var crawlDbCurrentQ = '';
  var crawlDbCurrentPage = 1;
  function renderCrawlDbPager(data) {
    var pagerEl = document.getElementById('crawlDbPager');
    if (!pagerEl) return;
    var total = data.total || 0;
    var perPage = data.per_page || 30;
    var page = data.page || 1;
    var totalPages = Math.max(1, Math.ceil(total / perPage));
    if (totalPages <= 1) { pagerEl.innerHTML = ''; return; }
    pagerEl.innerHTML = '<button class="btn" id="crawlDbPrev" type="button"' + (page <= 1 ? ' disabled' : '') + '>← 이전</button>'
      + '<span class="crawl-pager-info">' + page + ' / ' + totalPages + '</span>'
      + '<button class="btn" id="crawlDbNext" type="button"' + (page >= totalPages ? ' disabled' : '') + '>다음 →</button>';
    var prevBtn = document.getElementById('crawlDbPrev');
    var nextBtn = document.getElementById('crawlDbNext');
    if (prevBtn) prevBtn.addEventListener('click', function () { if (page > 1) loadCrawlDbList(crawlDbCurrentQ, page - 1); });
    if (nextBtn) nextBtn.addEventListener('click', function () { if (page < totalPages) loadCrawlDbList(crawlDbCurrentQ, page + 1); });
  }
  function loadCrawlDbList(q, page) {
    crawlDbCurrentQ = q || '';
    crawlDbCurrentPage = page || 1;
    var wrapEl = document.getElementById('crawlDbList');
    wrapEl.innerHTML = '<div class="crawl-db-empty">불러오는 중...</div>';
    var pagerElInit = document.getElementById('crawlDbPager');
    if (pagerElInit) pagerElInit.innerHTML = '';
    railApi('/api/crawl-dbs?q=' + encodeURIComponent(crawlDbCurrentQ) + '&page=' + crawlDbCurrentPage).then(function (data) {
      var items = data.items || [];
      if (!items.length) { wrapEl.innerHTML = '<div class="crawl-db-empty">검색된 크롤링 DB가 없습니다.</div>'; renderCrawlDbPager(data); return; }
      var uidMap = {};
      var rows = items.map(function (it) {
        uidMap[it.uid] = it;
        return '<tr data-uid="' + esc(it.uid) + '">'
          + '<td class="ct-main" data-label="키워드">' + esc(it.keyword || it.name) + '</td>'
          + '<td class="ct-muted" data-label="크롤러">' + esc(CRAWL_OBJECTS[it.crawlObject] || '-') + '</td>'
          + '<td class="ct-muted" data-label="요청자">' + esc(it.requester || '-') + '</td>'
          + '<td class="ct-muted" data-label="기간">' + formatCrawlDate(it.startDate) + ' ~ ' + formatCrawlDate(it.endDate) + '</td>'
          + '<td class="ct-muted" data-label="크기">' + formatCrawlSize(it.dbSize) + '</td>'
          + '</tr>';
      }).join('');
      wrapEl.innerHTML = '<table class="crawl-table"><thead><tr>'
        + '<th>키워드</th><th>크롤러</th><th>요청자</th><th>기간</th><th>크기</th>'
        + '</tr></thead><tbody>' + rows + '</tbody></table>';
      Array.prototype.forEach.call(wrapEl.querySelectorAll('tbody tr'), function (tr) {
        tr.addEventListener('click', function () {
          var it = uidMap[tr.dataset.uid];
          openCrawlDbFiles(it.uid, it.name, it.keyword);
        });
      });
      renderCrawlDbPager(data);
    }).catch(function (err) { wrapEl.innerHTML = '<div class="crawl-db-empty">' + esc(err.message || String(err)) + '</div>'; });
  }

  var crawlAnalyzeSource = null;
  var crawlCurrentDbLabel = '';
  function openCrawlDbFiles(uid, dbName, keyword) {
    crawlCurrentDbLabel = keyword || dbName || '';
    document.getElementById('crawlDbStep').hidden = true;
    document.getElementById('crawlFileStep').hidden = false;
    document.getElementById('crawlFileDbName').textContent = keyword || dbName;
    var wrapEl = document.getElementById('crawlFileList');
    wrapEl.innerHTML = '<div class="crawl-db-empty">불러오는 중...</div>';
    railApi('/api/crawl-dbs/' + encodeURIComponent(uid) + '/files').then(function (data) {
      var files = data.files || [];
      if (!files.length) { wrapEl.innerHTML = '<div class="crawl-db-empty">토큰화된 파일이 없습니다.</div>'; return; }
      var rows = files.map(function (f, i) {
        return '<tr data-idx="' + i + '">'
          + '<td class="ct-main" data-label="파일명">' + esc(f.csv_name) + '</td>'
          + '<td data-label="종류"><span class="ct-filetype ' + esc(f.type) + '">' + (f.type === 'token' ? '토큰화' : '원본') + '</span></td>'
          + '<td class="ct-muted" data-label="크기">' + formatCrawlSize(f.size) + '</td>'
          + '</tr>';
      }).join('');
      wrapEl.innerHTML = '<table class="crawl-table"><thead><tr>'
        + '<th>파일명</th><th>종류</th><th>크기</th>'
        + '</tr></thead><tbody>' + rows + '</tbody></table>';
      Array.prototype.forEach.call(wrapEl.querySelectorAll('tbody tr'), function (tr) {
        tr.addEventListener('click', function () { selectCrawlFile(uid, files[+tr.dataset.idx]); });
      });
    }).catch(function (err) { wrapEl.innerHTML = '<div class="crawl-db-empty">' + esc(err.message || String(err)) + '</div>'; });
  }

  function selectCrawlFile(uid, file) {
    var statusEl = document.getElementById('crawlStatus');
    statusEl.textContent = '';
    var progEl = document.getElementById('crawlProgress');
    var labelEl = document.getElementById('crawlProgressLabel');
    progEl.hidden = false; labelEl.textContent = '불러오는 중...';
    document.getElementById('crawlAnalyzeForm').hidden = true;

    postJson('/api/crawl-dbs/' + encodeURIComponent(uid) + '/select', { name: file.name }).then(function (res) {
      progEl.hidden = true;
      crawlAnalyzeStage = res.stage_id;
      crawlAnalyzeSource = res.crawl_source ? { uid: res.crawl_source.uid, name: res.crawl_source.name, db_name: crawlCurrentDbLabel } : null;
      document.getElementById('crawlProjectName').value = res.suggested_name || '';
      if (res.suggested_start_date) document.getElementById('crawlOptStartDate').value = res.suggested_start_date;
      if (res.suggested_end_date) document.getElementById('crawlOptEndDate').value = res.suggested_end_date;
      document.getElementById('crawlAnalyzeForm').hidden = false;
    }).catch(function (err) { progEl.hidden = true; statusEl.textContent = err.message || String(err); });
  }

  function startCrawlAnalyze() {
    if (!crawlAnalyzeStage) return;
    var statusEl = document.getElementById('crawlStatus');
    var sd = document.getElementById('crawlOptStartDate').value;
    var ed = document.getElementById('crawlOptEndDate').value;
    if (!sd || !ed) { statusEl.textContent = '분석 시작일/종료일을 선택해 주시기 바랍니다.'; return; }
    var splitOption = document.getElementById('crawlOptSplit').value;
    var option = {
      startdate: sd.replace(/-/g, ''),
      enddate: ed.replace(/-/g, ''),
      period: document.getElementById('crawlOptPeriod').value,
      weight: parseFloat(document.getElementById('crawlOptWeight').value) || 0.1,
      topword: parseInt(document.getElementById('crawlOptTopword').value, 10) || 500,
      graph_wordcnt: parseInt(document.getElementById('crawlOptGraphWordcnt').value, 10) || 10,
      split_option: splitOption,
      split_custom: splitOption.indexOf('직접') === 0 ? String(parseInt(document.getElementById('crawlOptSplitCustom').value, 10) || 10) : null,
      trace_standard: document.getElementById('crawlOptTraceStandard').value,
      filter_option: document.getElementById('crawlOptFilter').checked,
      ani_option: document.getElementById('crawlOptAni').checked,
    };
    var name = document.getElementById('crawlProjectName').value.trim();
    var btn = document.getElementById('btnCrawlStartAnalyze');
    var schedErr = scheduleError('crawl');
    if (schedErr) { statusEl.textContent = schedErr; return; }
    statusEl.textContent = ''; btn.disabled = true;
    postJson('/api/projects/analyze/start', withSchedule({ stage_id: crawlAnalyzeStage, name: name, option: option, crawl_source: crawlAnalyzeSource }, 'crawl')).then(function (res) {
      btn.disabled = false;
      crawlAnalyzeStage = null;
      closeUploadModal();
      afterSubmit('crawl', res);
    }).catch(function (err) { btn.disabled = false; statusEl.textContent = err.message || String(err); });
  }

  // ---------------------------------------------------------------
  // 진행 상황 모달
  // ---------------------------------------------------------------
  // 분석은 서버의 '작업'으로 실행된다 — 진행 상황 창·작업 목록·예약·중단은 공통 UI
  // (/shared-ui/jobs.js, 서버 system/jobs). 상태가 서버에 있어 새로고침·다른 기기에서도 이어진다.
  var jobPickers = {};
  function openProgressModal(jobId) {
    if (window.KNPUJobs) KNPUJobs.open(jobId, { autoOpenResult: true });
  }
  function scheduleError(key) {
    return jobPickers[key] ? jobPickers[key].validate() : '';
  }
  function withSchedule(payload, key) {
    var at = jobPickers[key] ? jobPickers[key].value() : null;
    if (at) payload.scheduled_at = at;
    return payload;
  }
  function afterSubmit(key, res) {
    if (jobPickers[key]) jobPickers[key].reset();
    if (res.status === 'scheduled' && window.KNPUJobs) KNPUJobs.toast('예약을 등록했습니다. 작업 목록에서 확인·변경할 수 있습니다.', 'ok');
    if (window.KNPUJobs) KNPUJobs.refresh();
    openProgressModal(res.job_id || res.pid);
  }
  function initJobs() {
    if (!window.KNPUJobs) return;
    KNPUJobs.init({
      service: 'kemkim',
      anchor: document.querySelector('#rail .sb-top'),
      onOpenResult: function (job) {
        loadRailProjects();
        if (job.result && job.result.project_id) switchProject(job.result.project_id);
      },
      onJobDone: function () { loadRailProjects(); }
    });
    var b1 = document.getElementById('btnStartAnalyze');
    if (b1) jobPickers.upload = KNPUJobs.schedulePicker(b1.parentNode, { button: b1 });
    var b2 = document.getElementById('btnCrawlStartAnalyze');
    if (b2) jobPickers.crawl = KNPUJobs.schedulePicker(b2.parentNode, { button: b2 });
  }

  // ---------------------------------------------------------------
  // 산점도 (KEM / KIM) — 확대/축소·이동 지원
  // ---------------------------------------------------------------
  var scale = 1, panX = 0, panY = 0;
  var isPanning = false, panMoved = false, dragStart = null, dragOrigPan = null;
  var plotLayout = null;      // {xmin,xmax,ymin,ymax,pad,w,h}
  var pointEls = {};          // word -> {circle, label, quadrant, rank}
  var labelRankOrder = [];    // word들을 rank(축에서 먼 순) 오름차순으로 정렬한 배열
  var rafPending = false;

  function quadrantOf(x, y, ax, ay) {
    if (x >= ax && y >= ay) return 'strong_signal';
    if (x <= ax && y >= ay) return 'weak_signal';
    if (x <= ax && y <= ay) return 'latent_signal';
    return 'well_known_signal';
  }

  function layoutXY(x, y) {
    if (!plotLayout) return { cx: 0, cy: 0 };
    var L = plotLayout;
    return {
      cx: L.pad + (x - L.xmin) / (L.xmax - L.xmin) * (L.w - 2 * L.pad),
      cy: L.h - L.pad - (y - L.ymin) / (L.ymax - L.ymin) * (L.h - 2 * L.pad),
    };
  }

  function resetZoomState() { scale = 1; panX = 0; panY = 0; }

  function applyTransform() {
    var vp = document.getElementById('viewport');
    if (vp) vp.setAttribute('transform', 'translate(' + panX + ',' + panY + ') scale(' + scale + ')');
    var zv = document.getElementById('zoomval');
    if (zv) zv.textContent = Math.round(scale * 100) + '%';
  }

  function scheduleVisibilityUpdate() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () { rafPending = false; applyVisibility(); });
  }

  function zoomBy(factor, cx, cy) {
    var wrap = document.getElementById('plotWrap');
    if (cx == null) cx = wrap.clientWidth / 2;
    if (cy == null) cy = wrap.clientHeight / 2;
    var newScale = Math.max(0.4, Math.min(16, scale * factor));
    var wx = (cx - panX) / scale, wy = (cy - panY) / scale;
    panX = cx - wx * newScale;
    panY = cy - wy * newScale;
    scale = newScale;
    applyTransform();
    scheduleVisibilityUpdate();
  }

  function buildPlotSkeleton() {
    var svg = document.getElementById('plot');
    pointEls = {};
    labelRankOrder = [];
    plotLayout = null;

    if (!graph) { svg.innerHTML = ''; return; }
    var section = graph[currentPlotTab];
    var coords = (section && section.coordinates) || {};
    var axis = section && section.axis;
    var words = Object.keys(coords);

    var wrap = document.getElementById('plotWrap');
    var w = wrap.clientWidth || 800, h = wrap.clientHeight || 600;
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);

    if (!words.length || !axis) {
      svg.innerHTML = '<text x="' + (w / 2) + '" y="' + (h / 2) + '" text-anchor="middle" fill="' + cssVar('--sidebar-muted') + '" font-size="13">표시할 좌표가 없습니다</text>';
      return;
    }

    var xs = words.map(function (k) { return coords[k][0]; }).concat([axis[0]]);
    var ys = words.map(function (k) { return coords[k][1]; }).concat([axis[1]]);
    var xmin = Math.min.apply(null, xs), xmax = Math.max.apply(null, xs);
    var ymin = Math.min.apply(null, ys), ymax = Math.max.apply(null, ys);
    if (xmin === xmax) { xmin -= 1; xmax += 1; }
    if (ymin === ymax) { ymin -= 1; ymax += 1; }
    var pad = 46;
    plotLayout = { xmin: xmin, xmax: xmax, ymin: ymin, ymax: ymax, pad: pad, w: w, h: h };

    var colors = {
      strong_signal: cssVar('--strong-signal'), weak_signal: cssVar('--weak-signal'),
      latent_signal: cssVar('--latent-signal'), well_known_signal: cssVar('--well-known-signal'),
    };
    var mutedColor = cssVar('--sidebar-muted');
    var textColor = cssVar('--sidebar-text');

    var axisXY = layoutXY(axis[0], axis[1]);
    var axisX = axisXY.cx, axisY = axisXY.cy;

    var parts = [];
    parts.push('<g id="viewport">');
    parts.push('<rect x="' + axisX + '" y="' + pad + '" width="' + Math.max(0, w - pad - axisX) + '" height="' + Math.max(0, axisY - pad) + '" fill="' + colors.strong_signal + '" fill-opacity="0.05"></rect>');
    parts.push('<rect x="' + pad + '" y="' + pad + '" width="' + Math.max(0, axisX - pad) + '" height="' + Math.max(0, axisY - pad) + '" fill="' + colors.weak_signal + '" fill-opacity="0.05"></rect>');
    parts.push('<rect x="' + pad + '" y="' + axisY + '" width="' + Math.max(0, axisX - pad) + '" height="' + Math.max(0, h - pad - axisY) + '" fill="' + colors.latent_signal + '" fill-opacity="0.05"></rect>');
    parts.push('<rect x="' + axisX + '" y="' + axisY + '" width="' + Math.max(0, w - pad - axisX) + '" height="' + Math.max(0, h - pad - axisY) + '" fill="' + colors.well_known_signal + '" fill-opacity="0.05"></rect>');
    parts.push('<line x1="' + axisX + '" y1="' + pad + '" x2="' + axisX + '" y2="' + (h - pad) + '" stroke="' + mutedColor + '" stroke-width="1" stroke-dasharray="4 4"></line>');
    parts.push('<line x1="' + pad + '" y1="' + axisY + '" x2="' + (w - pad) + '" y2="' + axisY + '" stroke="' + mutedColor + '" stroke-width="1" stroke-dasharray="4 4"></line>');

    var ranked = words.slice().sort(function (a, b) {
      var da = Math.pow(coords[a][0] - axis[0], 2) + Math.pow(coords[a][1] - axis[1], 2);
      var db = Math.pow(coords[b][0] - axis[0], 2) + Math.pow(coords[b][1] - axis[1], 2);
      return db - da;
    });
    labelRankOrder = ranked;
    var rankOf = {};
    ranked.forEach(function (wd, i) { rankOf[wd] = i + 1; });

    words.forEach(function (word) {
      var xy = coords[word];
      var pos = layoutXY(xy[0], xy[1]);
      var quadrant = quadrantOf(xy[0], xy[1], axis[0], axis[1]);
      parts.push('<circle class="pt" data-word="' + escAttr(word) + '" cx="' + pos.cx + '" cy="' + pos.cy
        + '" r="4" fill="' + colors[quadrant] + '"></circle>');
      parts.push('<text class="pt-label" data-word="' + escAttr(word) + '" x="' + (pos.cx + 6) + '" y="' + (pos.cy + 3)
        + '" font-size="10.5" fill="' + textColor + '">' + esc(word) + '</text>');
    });
    parts.push('<g id="traceOverlay"></g>');
    parts.push('</g>');
    svg.innerHTML = parts.join('');

    var circleEls = svg.querySelectorAll('.pt');
    var labelEls = svg.querySelectorAll('.pt-label');
    circleEls.forEach(function (el) {
      var word = el.getAttribute('data-word');
      pointEls[word] = { circle: el, label: null, quadrant: quadrantOf(coords[word][0], coords[word][1], axis[0], axis[1]), rank: rankOf[word] };
    });
    labelEls.forEach(function (el) {
      var word = el.getAttribute('data-word');
      if (pointEls[word]) pointEls[word].label = el;
    });
  }

  function applyVisibility() {
    if (!plotLayout) return;
    var budget = Math.max(15, Math.min(labelRankOrder.length, Math.round(40 * scale)));
    Object.keys(pointEls).forEach(function (word) {
      var pe = pointEls[word];
      var groupOn = groupVisible[pe.quadrant];
      var visible = groupOn && !hiddenWords[word];
      var matched = !searchQuery || word.toLowerCase().indexOf(searchQuery) >= 0;

      pe.circle.style.display = visible ? '' : 'none';
      pe.circle.style.opacity = (visible && searchQuery && !matched) ? '0.15' : '1';
      pe.circle.setAttribute('r', (matched && searchQuery) ? '6' : '4');
      pe.circle.removeAttribute('stroke');
      pe.circle.removeAttribute('stroke-width');

      if (pe.label) {
        var forced = searchQuery && matched;
        var withinBudget = pe.rank <= budget;
        var showLabel = visible && (document.getElementById('showAllLabels').checked || forced || withinBudget);
        pe.label.style.display = showLabel ? '' : 'none';
        pe.label.style.opacity = (showLabel && searchQuery && !matched) ? '0.15' : '1';
      }
    });
    document.getElementById('selCount').textContent = Object.keys(hiddenWords).length;
  }

  function bindPlotEvents() {
    var svg = document.getElementById('plot');
    var tooltip = document.getElementById('plotTooltip');

    svg.addEventListener('wheel', function (e) {
      if (!plotLayout) return;
      e.preventDefault();
      var rect = svg.getBoundingClientRect();
      var factor = window.KNPUZoom ? KNPUZoom.wheelFactor(e) : Math.exp(-e.deltaY * .0007);
      zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    svg.addEventListener('mousedown', function (e) {
      if (!plotLayout) return;
      isPanning = true; panMoved = false;
      dragStart = { x: e.clientX, y: e.clientY };
      dragOrigPan = { x: panX, y: panY };
    });
    window.addEventListener('mousemove', function (e) {
      if (isPanning) {
        var dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) panMoved = true;
        panX = dragOrigPan.x + dx; panY = dragOrigPan.y + dy;
        applyTransform();
        scheduleVisibilityUpdate();
        tooltip.style.display = 'none';
        return;
      }
      var t = e.target;
      if (t && t.classList && (t.classList.contains('pt') || t.classList.contains('pt-label'))) {
        var word = t.getAttribute('data-word');
        var section = graph[currentPlotTab];
        var xy = section.coordinates[word];
        tooltip.innerHTML = '<b>' + esc(word) + '</b>x ' + xy[0].toFixed(3) + ' · y ' + xy[1].toFixed(3);
        tooltip.style.display = 'block';
        var rect = svg.getBoundingClientRect();
        tooltip.style.left = (e.clientX - rect.left + 14) + 'px';
        tooltip.style.top = (e.clientY - rect.top + 10) + 'px';
      } else {
        tooltip.style.display = 'none';
      }
    });
    window.addEventListener('mouseup', function () { isPanning = false; });
    svg.addEventListener('mouseleave', function () { tooltip.style.display = 'none'; });

    svg.addEventListener('click', function (e) {
      if (panMoved) { panMoved = false; return; }
      var t = e.target;
      if (t && t.classList && (t.classList.contains('pt') || t.classList.contains('pt-label'))) {
        showDetail(t.getAttribute('data-word'));
        if (window.matchMedia('(max-width:1100px)').matches) openMobileDrawer('side');
      }
    });
  }

  function updateWordBadge() {
    if (!graph) { document.getElementById('wordBadge').innerHTML = '<span class="pulse"></span>-'; return; }
    var section = graph[currentPlotTab];
    var n = Object.keys(section.coordinates || {}).length;
    var strong = (section.signal && section.signal.strong_signal || []).length;
    document.getElementById('wordBadge').innerHTML = '<span class="pulse"></span>단어 ' + n.toLocaleString() + '개 · 강한 신호 ' + strong + '개';
  }

  // ---------------------------------------------------------------
  // 사분면 표시(그룹) 레전드
  // ---------------------------------------------------------------
  function renderGroupLegend() {
    var box = document.getElementById('groupLegend');
    if (!graph) { box.innerHTML = ''; return; }
    var signal = graph[currentPlotTab].signal || {};
    var html = '';
    SIGNAL_KEYS.forEach(function (sk) {
      var count = (signal[sk] || []).length;
      html += '<div class="group-row"><input type="checkbox" data-group="' + sk + '"' + (groupVisible[sk] ? ' checked' : '') + '>'
        + '<span class="signal-dot ' + sk + '"></span>'
        + '<span class="group-name">' + esc(SIGNAL_LABEL[sk]) + '</span>'
        + '<span class="group-cnt">' + count + '</span></div>';
    });
    box.innerHTML = html;
  }

  // ---------------------------------------------------------------
  // 단어 선택 · 표시 (해석 키워드로도 재사용됨)
  // ---------------------------------------------------------------
  function currentListedWords() {
    if (!graph) return [];
    var signal = graph[currentPlotTab].signal || {};
    var all = [];
    SIGNAL_KEYS.forEach(function (sk) {
      (signal[sk] || []).forEach(function (w) {
        if (!searchQuery || w.toLowerCase().indexOf(searchQuery) >= 0) all.push(w);
      });
    });
    return all;
  }

  function renderWordList() {
    var box = document.getElementById('wlBox');
    if (!graph) { box.innerHTML = ''; return; }
    var signal = graph[currentPlotTab].signal || {};
    var html = '';
    SIGNAL_KEYS.forEach(function (sk) {
      var list = (signal[sk] || []).filter(function (w) { return !searchQuery || w.toLowerCase().indexOf(searchQuery) >= 0; });
      if (!list.length) return;
      html += '<div class="wl-group-head"><span class="signal-dot ' + sk + '"></span>' + esc(SIGNAL_LABEL[sk]) + ' (' + list.length + ')</div>';
      list.forEach(function (w) {
        html += '<label class="wl-item"><input type="checkbox" data-word="' + escAttr(w) + '"' + (hiddenWords[w] ? ' checked' : '') + '><span class="wl-name">' + esc(w) + '</span></label>';
      });
    });
    box.innerHTML = html || '<div class="empty" style="padding:18px">일치하는 단어가 없습니다</div>';
    document.getElementById('selCount').textContent = Object.keys(hiddenWords).length;
  }

  function syncWlCheckbox(word) {
    try {
      var el = document.querySelector('#wlBox input[data-word="' + CSS.escape(word) + '"]');
      if (el) el.checked = !!hiddenWords[word];
    } catch (e) { /* CSS.escape 미지원 브라우저는 다음 목록 재구성 때 자연히 반영됨 */ }
  }

  function setWordHidden(word, hidden) {
    if (hidden) hiddenWords[word] = true; else delete hiddenWords[word];
    syncWlCheckbox(word);
    document.getElementById('selCount').textContent = Object.keys(hiddenWords).length;
    applyVisibility();
  }

  // ---------------------------------------------------------------
  // 해석용 키워드 피커 (단어 끄기와 완전히 별개의 선택 상태)
  // ---------------------------------------------------------------
  function currentInterpretableWords() {
    if (!graph) return [];
    var signal = graph[currentPlotTab].signal || {};
    var all = [];
    SIGNAL_KEYS.forEach(function (sk) {
      (signal[sk] || []).forEach(function (w) {
        if (!interpKwSearchQuery || w.toLowerCase().indexOf(interpKwSearchQuery) >= 0) all.push(w);
      });
    });
    return all;
  }

  function renderInterpretKeywordPicker() {
    var box = document.getElementById('interpKwChips');
    if (!graph) { box.innerHTML = ''; return; }
    var words = currentInterpretableWords();
    box.innerHTML = words.length ? words.map(function (w) {
      return '<label class="signal-chip' + (interpretKeywords[w] ? ' checked' : '') + '"><input type="checkbox" data-kw="' + escAttr(w) + '"'
        + (interpretKeywords[w] ? ' checked' : '') + '>' + esc(w) + '</label>';
    }).join('') : '<div class="hint">일치하는 단어가 없습니다</div>';
    document.getElementById('interpKwCount').textContent = Object.keys(interpretKeywords).length;
  }

  function setInterpretKeyword(word, checked) {
    if (checked) interpretKeywords[word] = true; else delete interpretKeywords[word];
    document.getElementById('interpKwCount').textContent = Object.keys(interpretKeywords).length;
    try {
      var chip = document.querySelector('#interpKwChips input[data-kw="' + CSS.escape(word) + '"]');
      if (chip) chip.closest('.signal-chip').classList.toggle('checked', checked);
    } catch (e) { /* 다음 렌더에서 자연히 반영됨 */ }
  }

  // ---------------------------------------------------------------
  // 단어 상세 (기간별 추이 스파크라인 + 이동 경로 추적)
  // ---------------------------------------------------------------
  function resetDetail() {
    currentDetailWord = null;
    clearTraceOverlay();
    document.getElementById('detail').innerHTML = '<div class="empty">산점도에서 점을 클릭하면<br>상세 지표와 기간별 추이가 표시됩니다</div>';
  }

  function membershipChips(word) {
    var chips = [];
    ['dov', 'dod'].forEach(function (tabKey) {
      var sig = graph[tabKey] && graph[tabKey].signal;
      if (!sig) return;
      SIGNAL_KEYS.forEach(function (sk) {
        if ((sig[sk] || []).indexOf(word) >= 0) {
          chips.push('<span class="signal-chip" style="cursor:default"><span class="signal-dot ' + sk + '"></span>' + (tabKey === 'dov' ? 'KEM' : 'KIM') + ' · ' + esc(SIGNAL_LABEL[sk]) + '</span>');
        }
      });
    });
    return chips.join(' ');
  }

  function sparklineSvg(values) {
    var w = 140, h = 26, pad = 2;
    var present = values.filter(function (v) { return v != null; });
    if (!present.length) return '';
    var mn = Math.min.apply(null, present), mx = Math.max.apply(null, present);
    if (mn === mx) { mn -= 1; mx += 1; }
    var step = values.length > 1 ? (w - 2 * pad) / (values.length - 1) : 0;
    var pts = [];
    values.forEach(function (v, i) {
      if (v == null) return;
      var x = pad + i * step;
      var y = h - pad - (v - mn) / (mx - mn) * (h - 2 * pad);
      pts.push(x + ',' + y);
    });
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none"><polyline points="' + pts.join(' ')
      + '" fill="none" stroke="' + cssVar('--accent') + '" stroke-width="1.6"></polyline></svg>';
  }

  function clearTraceOverlay() {
    var g = document.getElementById('traceOverlay');
    if (g) g.innerHTML = '';
  }

  function drawTraceOverlay(word) {
    clearTraceOverlay();
    var g = document.getElementById('traceOverlay');
    if (!g || !graph.trace) return;
    var pts = (graph.trace[currentPlotTab] || {})[word];
    if (!pts || pts.length < 2) return;
    var dotColor = cssVar('--text-strong');
    var html = '';
    var coordsStr = pts.map(function (p) { var xy = layoutXY(p.x, p.y); return xy.cx + ',' + xy.cy; }).join(' ');
    html += '<polyline class="trace-path" points="' + coordsStr + '"></polyline>';
    pts.forEach(function (p) {
      var xy = layoutXY(p.x, p.y);
      html += '<circle class="trace-dot" cx="' + xy.cx + '" cy="' + xy.cy + '" r="3" fill="' + dotColor + '"></circle>';
      html += '<text class="trace-label" x="' + (xy.cx + 5) + '" y="' + (xy.cy - 5) + '">' + esc(p.period) + '</text>';
    });
    g.innerHTML = html;
  }

  function showDetail(word) {
    var section = graph[currentPlotTab];
    var xy = section.coordinates[word];
    if (!xy) return;
    currentDetailWord = word;

    var html = '';
    html += '<div style="font-size:19px;font-weight:800;margin-bottom:8px;color:var(--text-strong)">' + esc(word) + '</div>';
    html += '<div style="margin-bottom:10px">' + membershipChips(word) + '</div>';
    html += '<div class="metric"><span>' + (currentPlotTab === 'dov' ? '평균 단어 빈도(TF)' : '평균 문서 빈도(DF)') + '</span><span>' + xy[0].toFixed(4) + '</span></div>';
    html += '<div class="metric"><span>시간가중 증가율</span><span>' + xy[1].toFixed(4) + '</span></div>';

    var periodKeys = Object.keys(graph.periods || {}).sort();
    if (periodKeys.length) {
      var sparkHtml = '';
      ['TF', 'DF', 'DoV', 'DoD'].forEach(function (metric) {
        var values = periodKeys.map(function (pk) {
          var pd = graph.periods[pk];
          return (pd && pd[metric] && (word in pd[metric])) ? pd[metric][word] : null;
        });
        var spark = sparklineSvg(values);
        if (!spark) return;
        var last = null;
        for (var i = values.length - 1; i >= 0; i--) { if (values[i] != null) { last = values[i]; break; } }
        sparkHtml += '<div class="spark-row"><span class="spark-label">' + metric + '</span>' + spark
          + '<span class="spark-last">' + (last != null ? last.toFixed(2) : '-') + '</span></div>';
      });
      if (sparkHtml) {
        html += '<div class="row" style="margin-top:14px"><label>기간별 추이</label></div>' + sparkHtml;
      }
    }

    var tracePts = (graph.trace && graph.trace[currentPlotTab] && graph.trace[currentPlotTab][word]) || [];
    if (tracePts.length > 1) {
      html += '<div class="row" style="margin-top:14px"><label>이동 경로 (그래프에 점선 표시)</label></div>';
      tracePts.forEach(function (p) {
        html += '<div class="metric"><span>' + esc(p.period) + '</span><span>x ' + p.x.toFixed(3) + ' · y ' + p.y.toFixed(3) + '</span></div>';
      });
    }

    html += '<button class="btn primary" id="detailSigBtn" type="button" style="width:100%;margin-top:14px">✦ AI 신호 해석</button>';
    html += '<div class="chk-row" style="margin-top:14px">'
      + '<input type="checkbox" id="detailSelectChk" ' + (hiddenWords[word] ? 'checked' : '') + '>'
      + '<label for="detailSelectChk">이 단어 끄기 (그래프에서 숨기기)</label></div>';

    document.getElementById('detail').innerHTML = html;
    document.getElementById('detailSigBtn').addEventListener('click', function () { runSignalAnalysis(word); });
    document.getElementById('detailSelectChk').addEventListener('change', function (e) {
      setWordHidden(word, e.target.checked);
    });

    drawTraceOverlay(word);
  }

  // ---------------------------------------------------------------
  // 해석
  // ---------------------------------------------------------------
  // 토큰 파일(token_X.parquet)에 대응하는 원본 파일(X.parquet)
  function rawNameForToken(name) { return String(name || '').replace(/^token_/, ''); }

  function updateSourceStatusUI() {
    document.getElementById('sourceFileLabel').textContent = hasSource
      ? '원본 CSV 첨부됨 (다시 올리면 교체)'
      : '원본(토큰화 전) CSV 업로드';
    var ref = currentMeta && currentMeta.source_ref;
    var refEl = document.getElementById('sourceRef');
    if (hasSource) {
      refEl.hidden = false;
      refEl.innerHTML = ref
        ? '첨부된 원본: <b>' + esc(ref.db_name || '크롤링 DB') + '</b> · ' + esc(ref.csv_name || ref.name)
        : '첨부된 원본: 직접 업로드한 CSV';
    } else {
      refEl.hidden = true;
    }
    // 크롤링 DB에서 바로 분석한 프로젝트라면 그 DB의 원본을 한 번에 불러올 수 있게 한다
    var cs = currentMeta && currentMeta.crawl_source;
    var btn = document.getElementById('btnSourceSuggest');
    var alreadyLinked = ref && cs && ref.uid === cs.uid && ref.name === rawNameForToken(cs.name);
    if (cs && cs.uid && cs.name && !alreadyLinked) {
      btn.hidden = false;
      btn.textContent = '분석에 쓴 DB' + (cs.db_name ? '(' + cs.db_name + ')' : '') + '의 원본 불러오기';
    } else {
      btn.hidden = true;
    }
  }

  function attachSourceFromDb(uid, name, dbName) {
    var statusEl = document.getElementById('sourceStatus');
    var modalOpen = !document.getElementById('sourceDbModal').hidden;
    var modalStatus = document.getElementById('srcDbStatus');
    var prog = document.getElementById('srcDbProgress');
    var suggestBtn = document.getElementById('btnSourceSuggest');
    statusEl.textContent = ''; statusEl.className = 'modal-status';
    modalStatus.textContent = ''; modalStatus.className = 'modal-status';
    if (modalOpen) prog.hidden = false;
    else { statusEl.textContent = '크롤링 DB에서 원본을 불러오는 중...'; }
    suggestBtn.disabled = true;
    return postJson('/api/projects/' + projectId + '/source/from-crawl-db', { uid: uid, name: name, db_name: dbName || '' }).then(function (res) {
      prog.hidden = true; suggestBtn.disabled = false;
      hasSource = true;
      if (currentMeta) { currentMeta.has_source = true; currentMeta.source_ref = res.source_ref; }
      updateSourceStatusUI();
      closeSourceDbModal();
      statusEl.textContent = '크롤링 DB의 원본을 첨부했습니다. 바로 해석할 수 있습니다.'; statusEl.className = 'modal-status ok';
    }).catch(function (err) {
      prog.hidden = true; suggestBtn.disabled = false;
      var msg = err.message || String(err);
      if (modalOpen) { modalStatus.textContent = msg; modalStatus.className = 'modal-status err'; }
      else { statusEl.textContent = msg; statusEl.className = 'modal-status err'; }
    });
  }

  // ── 크롤링 DB 선택 창(해석용 원본) ──
  var srcDbQ = '';
  function openSourceDbModal() {
    document.getElementById('sourceDbModal').hidden = false;
    document.getElementById('srcDbStep').hidden = false;
    document.getElementById('srcFileStep').hidden = true;
    document.getElementById('srcDbStatus').textContent = '';
    document.getElementById('srcDbProgress').hidden = true;
    document.getElementById('srcDbSearch').value = srcDbQ;
    srcLoadList(srcDbQ, 1);
  }
  function closeSourceDbModal() { document.getElementById('sourceDbModal').hidden = true; }

  function srcLoadList(q, page) {
    srcDbQ = q || '';
    var wrapEl = document.getElementById('srcDbList');
    var pagerEl = document.getElementById('srcDbPager');
    wrapEl.innerHTML = '<div class="crawl-db-empty">불러오는 중...</div>';
    pagerEl.innerHTML = '';
    railApi('/api/crawl-dbs?q=' + encodeURIComponent(srcDbQ) + '&page=' + (page || 1)).then(function (data) {
      var items = data.items || [];
      if (!items.length) { wrapEl.innerHTML = '<div class="crawl-db-empty">검색된 크롤링 DB가 없습니다.</div>'; return; }
      var byUid = {};
      wrapEl.innerHTML = '<table class="crawl-table"><thead><tr><th>키워드</th><th>크롤러</th><th>요청자</th><th>기간</th><th>크기</th></tr></thead><tbody>'
        + items.map(function (it) {
          byUid[it.uid] = it;
          return '<tr data-uid="' + esc(it.uid) + '">'
            + '<td class="ct-main" data-label="키워드">' + esc(it.keyword || it.name) + '</td>'
            + '<td class="ct-muted" data-label="크롤러">' + esc(CRAWL_OBJECTS[it.crawlObject] || '-') + '</td>'
            + '<td class="ct-muted" data-label="요청자">' + esc(it.requester || '-') + '</td>'
            + '<td class="ct-muted" data-label="기간">' + formatCrawlDate(it.startDate) + ' ~ ' + formatCrawlDate(it.endDate) + '</td>'
            + '<td class="ct-muted" data-label="크기">' + formatCrawlSize(it.dbSize) + '</td></tr>';
        }).join('') + '</tbody></table>';
      Array.prototype.forEach.call(wrapEl.querySelectorAll('tbody tr'), function (tr) {
        tr.addEventListener('click', function () { var it = byUid[tr.dataset.uid]; srcOpenFiles(it.uid, it.keyword || it.name); });
      });
      var total = data.total || items.length, perPage = data.per_page || 30, cur = data.page || 1;
      var pages = Math.max(1, Math.ceil(total / perPage));
      if (pages > 1) {
        pagerEl.innerHTML = '<button class="btn" type="button" data-p="' + (cur - 1) + '"' + (cur <= 1 ? ' disabled' : '') + '>← 이전</button>'
          + '<span class="crawl-pager-info">' + cur + ' / ' + pages + '</span>'
          + '<button class="btn" type="button" data-p="' + (cur + 1) + '"' + (cur >= pages ? ' disabled' : '') + '>다음 →</button>';
        Array.prototype.forEach.call(pagerEl.querySelectorAll('button[data-p]'), function (b) {
          b.addEventListener('click', function () { srcLoadList(srcDbQ, +b.dataset.p); });
        });
      }
    }).catch(function (err) { wrapEl.innerHTML = '<div class="crawl-db-empty">' + esc(err.message || String(err)) + '</div>'; });
  }

  function srcOpenFiles(uid, label) {
    document.getElementById('srcDbStep').hidden = true;
    document.getElementById('srcFileStep').hidden = false;
    document.getElementById('srcFileDbName').textContent = label;
    var wrapEl = document.getElementById('srcFileList');
    wrapEl.innerHTML = '<div class="crawl-db-empty">불러오는 중...</div>';
    railApi('/api/crawl-dbs/' + encodeURIComponent(uid) + '/files?kind=raw').then(function (data) {
      var files = data.files || [];
      if (!files.length) { wrapEl.innerHTML = '<div class="crawl-db-empty">원본 파일이 없습니다.</div>'; return; }
      wrapEl.innerHTML = '<table class="crawl-table"><thead><tr><th>파일명</th><th>종류</th><th>크기</th></tr></thead><tbody>'
        + files.map(function (f, i) {
          return '<tr data-idx="' + i + '"><td class="ct-main" data-label="파일명">' + esc(f.csv_name) + '</td>'
            + '<td data-label="종류"><span class="ct-filetype raw">원본</span></td>'
            + '<td class="ct-muted" data-label="크기">' + formatCrawlSize(f.size) + '</td></tr>';
        }).join('') + '</tbody></table>';
      Array.prototype.forEach.call(wrapEl.querySelectorAll('tbody tr'), function (tr) {
        tr.addEventListener('click', function () { attachSourceFromDb(uid, files[+tr.dataset.idx].name, label); });
      });
    }).catch(function (err) { wrapEl.innerHTML = '<div class="crawl-db-empty">' + esc(err.message || String(err)) + '</div>'; });
  }

  function uploadSource(file) {
    var statusEl = document.getElementById('sourceStatus');
    statusEl.textContent = ''; statusEl.className = 'modal-status';
    if (!file) return;
    if (!/\.csv$/i.test(file.name)) { statusEl.textContent = 'CSV 파일만 업로드할 수 있습니다.'; statusEl.className = 'modal-status err'; return; }

    var progEl = document.getElementById('sourceProgress');
    var fillEl = document.getElementById('sourceProgressFill');
    var labelEl = document.getElementById('sourceProgressLabel');
    progEl.hidden = false; fillEl.style.width = '0%'; labelEl.textContent = '업로드 중... 0%';

    var fd = new FormData();
    fd.append('file', file);
    uploadWithProgress('/api/projects/' + projectId + '/source', fd, function (pct) {
      fillEl.style.width = pct + '%'; labelEl.textContent = '업로드 중... ' + pct + '%';
    }).then(function () {
      progEl.hidden = true;
      hasSource = true;
      if (currentMeta) { currentMeta.has_source = true; currentMeta.source_ref = null; }
      updateSourceStatusUI();
      statusEl.textContent = '원본 CSV가 저장되었습니다.'; statusEl.className = 'modal-status ok';
    }).catch(function (err) {
      progEl.hidden = true;
      statusEl.textContent = err.message || String(err); statusEl.className = 'modal-status err';
    });
  }

  function markContext(context, keyword) {
    var marker = '_____' + keyword + '_____';
    return esc(context).split(esc(marker)).join('<mark>' + esc(keyword) + '</mark>');
  }

  function renderInterpretResult(interp) {
    currentInterpretation = interp;
    var box = document.getElementById('interpretResult');
    var html = '';
    html += '<div class="interp-summary">매칭 문서 ' + (interp.matched_documents || 0).toLocaleString() + '건 · '
      + esc((interp.match_mode || 'or').toUpperCase()) + ' 검색 · ' + esc((interp.keywords || []).join(', ')) + '</div>';

    if (interp.ai_analysis) {
      html += '<div class="ai-box">' + esc(interp.ai_analysis) + '</div>';
    } else if (interp.ai_error) {
      html += '<div class="hint" style="color:var(--danger)">' + esc(interp.ai_error) + '</div>';
    }
    if (interp.ai_prompt) html += promptHtml({ system: '', user: interp.ai_prompt });

    // 뉴스기사를 사이드바에 전부 풀어놓지 않고, 단어(키워드)당 한 줄만 보여준 뒤 클릭하면
    // 모달에서 기사 목록을 확인하도록 한다 — 목록 자체는 스크롤 가능한 고정 높이 박스.
    html += '<div class="wl-box" style="max-height:220px">';
    (interp.results || []).forEach(function (r) {
      html += '<div class="rev-item" data-kw-tab="' + escAttr(r.keyword) + '">'
        + '<span class="rev-label">' + esc(r.keyword) + '</span>'
        + '<span class="rev-date">' + r.count + '건</span></div>';
    });
    html += '</div>';

    if (interp.id) {
      html += '<a class="btn" style="display:block;text-align:center;text-decoration:none;margin-top:10px" href="/api/projects/' + projectId + '/interpretations/' + interp.id + '/export">CSV로 내보내기</a>';
    }
    box.innerHTML = html;
    box.querySelectorAll('[data-kw-tab]').forEach(function (el) {
      el.addEventListener('click', function () { openArticleModal(el.getAttribute('data-kw-tab')); });
    });
  }

  function openArticleModal(keyword) {
    if (!currentInterpretation) return;
    var entry = (currentInterpretation.results || []).find(function (r) { return r.keyword === keyword; });
    document.getElementById('articleModalTitle').textContent = keyword + ' · ' + (entry ? entry.count : 0) + '건';
    var body = document.getElementById('articleModalBody');
    var matches = (entry && entry.matches) || [];
    if (!matches.length) {
      body.innerHTML = '<div class="empty">매칭된 기사가 없습니다</div>';
    } else {
      body.innerHTML = matches.map(function (m, i) {
        return '<div class="interp-match">'
          + '<div class="im-meta">' + esc(m.title || '') + (m.date ? ' · ' + esc(m.date) : '') + '</div>'
          + '<div>' + markContext(m.context, keyword) + '</div>'
          + (m.full_text ? '<button class="btn btn-sm im-expand" data-idx="' + i + '">원문 보기</button>' +
            '<div class="im-full" data-idx="' + i + '" hidden></div>' : '')
          + '</div>';
      }).join('');
      body.querySelectorAll('.im-expand').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var idx = parseInt(btn.getAttribute('data-idx'), 10);
          var full = body.querySelector('.im-full[data-idx="' + idx + '"]');
          var isHidden = full.hidden;
          full.hidden = !isHidden;
          btn.textContent = isHidden ? '원문 접기' : '원문 보기';
          if (isHidden && !full.textContent) full.textContent = matches[idx].full_text;
        });
      });
    }
    closeMobileDrawers();
    document.getElementById('articleModal').hidden = false;
  }

  function doInterpret() {
    var keywords = Object.keys(interpretKeywords);
    var statusEl = document.getElementById('interpretStatus');
    if (!keywords.length) { statusEl.textContent = '해석할 키워드를 위 목록에서 선택해 주시기 바랍니다.'; statusEl.className = 'modal-status err'; return; }
    if (!hasSource) { statusEl.textContent = '먼저 원본(토큰화 전) CSV를 업로드해 주시기 바랍니다.'; statusEl.className = 'modal-status err'; return; }
    var matchMode = document.querySelector('input[name=matchMode]:checked').value;
    var useAi = document.getElementById('useAi').checked;
    var btn = document.getElementById('btnInterpret');
    btn.disabled = true;
    statusEl.textContent = '해석 실행 중...'; statusEl.className = 'modal-status';
    postJson('/api/projects/' + projectId + '/interpret', {
      keywords: keywords, match_mode: matchMode, use_ai: useAi
    }).then(function (interp) {
      btn.disabled = false;
      statusEl.textContent = '완료되었습니다.'; statusEl.className = 'modal-status ok';
      renderInterpretResult(interp);
      loadInterpretations();
    }).catch(function (err) {
      btn.disabled = false;
      statusEl.textContent = err.message || String(err); statusEl.className = 'modal-status err';
    });
  }

  function loadInterpretations() {
    clearTimeout(interpretationPoll);
    if (!projectId) return;
    var selectedProject = projectId;
    var seq = ++interpretationRequest;
    api('/api/projects/' + selectedProject + '/interpretations').then(function (res) {
      if (projectId !== selectedProject || seq !== interpretationRequest) return;
      interpretationsList = res.interpretations || [];
      interpretationJobs = res.jobs || [];
      renderInterpretationList();
    }).catch(function () { }).finally(function () {
      if (projectId === selectedProject && seq === interpretationRequest) interpretationPoll = setTimeout(loadInterpretations, document.hidden ? 10000 : 3000);
    });
  }

  function resumeSignalJob(job) {
    if (observedSignalJob === job.id && !document.getElementById('signalModal').hidden) return;
    observedSignalJob = job.id;
    signalBusy = false;
    openSignalModal(job.title);
    document.getElementById('signalModalBody').innerHTML = loadingBlockHtml(job.stage || 'AI 해석을 실행하고 있습니다.');
    pollSignalJob(job.id, function (result) {
      if (observedSignalJob !== job.id) return;
      if (job.kind === 'signal_group') renderGroupResult(result); else renderSignalResult(result, false);
      loadInterpretations();
    }, function (err) {
      if (observedSignalJob === job.id) document.getElementById('signalModalBody').textContent = err.message;
      loadInterpretations();
    });
  }

  function renderInterpretationList() {
    var box = document.getElementById('interpretationList');
    if (!interpretationsList.length && !interpretationJobs.length) { box.innerHTML = '<div class="empty" style="padding:14px 0">아직 해석 결과가 없습니다</div>'; return; }
    var html = interpretationJobs.map(function (job) {
      return '<button type="button" class="rev-item interpretation-running" data-signal-job="' + escAttr(job.id) + '">'
        + '<span class="sig-spin" aria-hidden="true"></span><span class="rev-label">' + esc(job.title)
        + '<small>' + esc(job.stage || 'AI 해석 실행 중') + '</small></span><span class="rev-date">작업 중</span></button>';
    }).join('');
    interpretationsList.slice().reverse().forEach(function (it) {
      var kindTag = it.kind === 'signal' ? '📈 ' : it.kind === 'signal_group' ? '🧭 ' : '';
      html += '<div class="rev-item" data-interp="' + escAttr(it.id) + '" data-kind="' + escAttr(it.kind || 'keyword') + '">'
        + '<span class="rev-label">' + kindTag + esc((it.keywords || []).join(', ')) + (it.kind === 'signal' ? ' 신호' : '') + (it.has_ai ? ' 🤖' : '') + '</span>'
        + '<span class="rev-date">' + esc(fmtAnalyzedAt(it.created_at)) + '</span></div>';
    });
    box.innerHTML = html;
    box.querySelectorAll('[data-signal-job]').forEach(function (button) {
      button.addEventListener('click', function () {
        var job = interpretationJobs.find(function (j) { return j.id === button.getAttribute('data-signal-job'); });
        if (job && (job.kind === 'signal' || job.kind === 'signal_group')) resumeSignalJob(job);
        else if (window.KNPULLMActivity) KNPULLMActivity.open();
      });
    });
    box.querySelectorAll('[data-interp]').forEach(function (el) {
      el.addEventListener('click', function () {
        observedSignalJob = null;
        signalBusy = false;
        var id = el.getAttribute('data-interp');
        var kind = el.getAttribute('data-kind');
        api('/api/projects/' + projectId + '/interpretations/' + id).then(function (it) {
          if (kind === 'signal' || it.kind === 'signal') { openSignalModal("'" + it.word + "' 신호 해석"); renderSignalResult(it, false); }
          else if (kind === 'signal_group' || it.kind === 'signal_group') { openSignalModal('신호군 종합 해석'); renderGroupResult(it); }
          else renderInterpretResult(it);
        });
      });
    });
  }

  // ---------------------------------------------------------------
  // AI 신호 해석 (단어별 신호 진화 / 신호군 종합)
  // ---------------------------------------------------------------
  var SIG_COLOR_VAR = { strong_signal: '--strong-signal', weak_signal: '--weak-signal', latent_signal: '--latent-signal', well_known_signal: '--well-known-signal' };
  function sigColor(stage) {
    var v = SIG_COLOR_VAR[stage];
    return v ? getComputedStyle(document.documentElement).getPropertyValue(v).trim() || '#888' : 'transparent';
  }
  function sigBadge(stage, prefix) {
    if (!SIGNAL_LABEL[stage]) return '<span class="sig-badge" style="background:var(--latent-signal)">' + (prefix ? esc(prefix) + ' ' : '') + '해당 없음</span>';
    return '<span class="sig-badge" style="background:var(' + SIG_COLOR_VAR[stage] + ')">' + (prefix ? esc(prefix) + ' · ' : '') + esc(SIGNAL_LABEL[stage]) + '</span>';
  }
  function graphHasWord(w) {
    return !!(graph && ((graph.dov && graph.dov.coordinates && w in graph.dov.coordinates) || (graph.dod && graph.dod.coordinates && w in graph.dod.coordinates)));
  }
  function highlight(text, word) {
    return esc(text).split(esc(word)).join('<mark>' + esc(word) + '</mark>');
  }
  var signalBusy = false;
  function openSignalModal(title) {
    document.getElementById('signalModalTitle').textContent = title;
    closeMobileDrawers();
    document.getElementById('signalModal').hidden = false;
  }
  function closeSignalModal() { document.getElementById('signalModal').hidden = true; observedSignalJob = null; signalBusy = false; }

  // 기간별 DoV 곡선 + 국면 배경 띠
  function signalChartSvg(profile) {
    var s = profile.series || [];
    if (!s.length) return '';
    var W = 960, H = 210, L = 44, R = 14, T = 16, B = 34;
    var vals = s.map(function (r) { return r.DoV; });
    var dfv = s.map(function (r) { return r.DF; });
    var mx = Math.max.apply(null, vals.map(function (v) { return v || 0; }).concat([0.0001]));
    var mxDf = Math.max.apply(null, dfv.map(function (v) { return v || 0; }).concat([1]));
    var step = s.length > 1 ? (W - L - R) / (s.length - 1) : 0;
    var X = function (i) { return L + (s.length > 1 ? i * step : (W - L - R) / 2); };
    var Y = function (v) { return T + (H - T - B) * (1 - v / mx); };
    var Yd = function (v) { return T + (H - T - B) * (1 - v / mxDf); };
    var idx = {}; s.forEach(function (r, i) { idx[r.period] = i; });
    var out = '<div class="sig-chart-wrap"><svg class="sig-chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="기간별 신호 추이">';
    (profile.phases || []).forEach(function (ph) {
      var a = idx[ph.periods[0]], b = idx[ph.periods[ph.periods.length - 1]];
      var x0 = Math.max(L, X(a) - step / 2), x1 = Math.min(W - R, X(b) + step / 2);
      if (s.length === 1) { x0 = L; x1 = W - R; }
      out += '<rect x="' + x0 + '" y="' + T + '" width="' + Math.max(2, x1 - x0) + '" height="' + (H - T - B) + '" fill="' + sigColor(ph.stage) + '" opacity="0.10"/>';
      out += '<text x="' + (x0 + 6) + '" y="' + (T + 13) + '" font-size="11" font-weight="700" fill="' + sigColor(ph.stage) + '">' + esc(ph.label) + '</text>';
    });
    [0, 0.5, 1].forEach(function (f) {
      var y = T + (H - T - B) * (1 - f);
      out += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '" stroke="currentColor" opacity="0.08"/>';
      out += '<text x="' + (L - 6) + '" y="' + (y + 4) + '" font-size="10" text-anchor="end" fill="currentColor" opacity="0.5">' + (mx * f).toFixed(mx < 1 ? 2 : 0) + '</text>';
    });
    var dfPts = dfv.map(function (v, i) { return v == null ? null : X(i) + ',' + Yd(v); }).filter(Boolean);
    if (dfPts.length > 1) out += '<polyline points="' + dfPts.join(' ') + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.35"/>';
    var pts = vals.map(function (v, i) { return v == null ? null : X(i) + ',' + Y(v); }).filter(Boolean);
    if (pts.length > 1) out += '<polyline points="' + pts.join(' ') + '" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round"/>';
    var kem = {}; ((profile.stages || {}).kem || []).forEach(function (r) { kem[r.period] = r; });
    vals.forEach(function (v, i) {
      if (v == null) return;
      var st = kem[s[i].period] || {};
      // 집계가 끝나지 않은 기간은 속이 빈 점으로 표시해 실제 감소와 구분한다
      var fill = st.partial ? 'var(--sidebar-bg)' : sigColor(st.stage);
      var stroke = st.partial ? sigColor(st.stage) : 'var(--sidebar-bg)';
      out += '<circle cx="' + X(i) + '" cy="' + Y(v) + '" r="4.5" fill="' + fill + '" stroke="' + stroke + '" stroke-width="2"><title>' + esc(s[i].label) + ' DoV ' + v.toFixed(3) + (st.partial ? ' (집계 중)' : '') + '</title></circle>';
    });
    var every = Math.ceil(s.length / 12);
    s.forEach(function (r, i) {
      if (i % every && i !== s.length - 1) return;
      out += '<text x="' + X(i) + '" y="' + (H - 12) + '" font-size="10.5" text-anchor="middle" fill="currentColor" opacity="0.6">' + esc(r.label) + '</text>';
    });
    return out + '</svg></div><div class="sig-legend"><span><svg width="18" height="4"><line x1="0" y1="2" x2="18" y2="2" stroke="var(--accent)" stroke-width="2.5"/></svg>DoV(단어 빈도 가중치)</span>'
      + '<span><svg width="18" height="4"><line x1="0" y1="2" x2="18" y2="2" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 4" opacity=".5"/></svg>DF(문서 빈도)</span>'
      + SIGNAL_KEYS.map(function (k) { return '<span><span class="signal-dot ' + k + '"></span>' + SIGNAL_LABEL[k] + '</span>'; }).join('') + '</div>';
  }

  function signalTimelineHtml(profile, ctx) {
    var kem = {}, kim = {};
    ((profile.stages || {}).kem || []).forEach(function (r) { kem[r.period] = r; });
    ((profile.stages || {}).kim || []).forEach(function (r) { kim[r.period] = r; });
    var byP = (ctx && ctx.by_period) || {};
    return '<div class="sig-timeline">' + (profile.series || []).map(function (r) {
      var a = kem[r.period] || {}, b = kim[r.period] || {};
      var cell = function (st, cls, tag) {
        var ok = SIGNAL_LABEL[st.stage];
        var g = st.growth != null ? (st.growth > 0 ? '+' : '') + Math.round(st.growth) + '%' : (st.new ? '신규' : '');
        return '<div class="st ' + cls + ' ' + (ok ? st.stage : 'absent') + '" title="' + tag + ' ' + (ok ? SIGNAL_LABEL[st.stage] : '미등장') + (g ? ' · 증가율 ' + g : '') + (st.partial ? ' · 집계 중' : '') + '">'
          + tag + ' ' + (ok ? SIGNAL_LABEL[st.stage].replace(' 신호', '') : '-') + (st.partial ? '*' : '') + '</div>';
      };
      var docs = byP[r.period] ? byP[r.period].docs : null;
      return '<div class="sig-cell"><div class="p">' + esc(r.label) + '</div>' + cell(a, '', 'KEM') + cell(b, 'kim', 'KIM')
        + (docs != null ? '<div class="d">기사 ' + docs + '건</div>' : '') + '</div>';
    }).join('') + '</div>' + ((profile.partial || []).length ? '<div class="hint" style="margin-top:4px">* 집계가 끝나지 않은 기간은 감소처럼 보일 수 있어 직전 단계를 이어서 표시합니다.</div>' : '');
  }

  function evidenceHtml(ids, snippets, word) {
    var map = {}; (snippets || []).forEach(function (sn) { map[sn.id] = sn; });
    var items = (ids || []).map(function (id) { return map[id]; }).filter(Boolean);
    if (!items.length) return '';
    return '<div class="sig-evidence">' + items.map(function (sn) {
      return '<div class="sig-ev"><div class="m">' + esc(sn.id) + ' · ' + esc(sn.date) + (sn.title ? ' · ' + esc(sn.title) : '') + '</div>' + highlight(sn.context, sn.word || word) + '</div>';
    }).join('') + '</div>';
  }

  function termChips(terms, clickable) {
    return (terms || []).map(function (t) {
      var term = typeof t === 'string' ? t : t.term;
      var isNew = typeof t === 'object' && t.new;
      if (clickable && graphHasWord(term)) return '<button type="button" class="sig-term' + (isNew ? ' new' : '') + '" data-sigword="' + escAttr(term) + '" title="이 단어 신호 해석">' + esc(term) + '</button>';
      return '<span class="sig-term' + (isNew ? ' new' : '') + '">' + esc(term) + (isNew ? ' ·새' : '') + '</span>';
    }).join('');
  }

  // 해석 모델 표시와 앞선 실패 사유
  function llmUsedHtml(llm) {
    if (!llm) return '';
    var cost = llm.provider === 'openai' ? ' · 추정 비용 $' + Number(llm.cost_usd || 0).toFixed(4) : '';
    var notes = (llm.notes || []).filter(Boolean);
    return '<div class="sig-llm">해석 모델: <b>' + esc(llm.used) + '</b>' + cost
      + (notes.length ? '<div class="sig-meta">' + notes.map(esc).join('<br>') + '</div>' : '') + '</div>';
  }

  // AI에게 보낸 프롬프트(시스템 지시 + 실제 입력) — 기본은 닫힌 상태
  function promptHtml(prompt) {
    if (!prompt) return '';
    var sys = prompt.system || '', user = prompt.user || '';
    return '<details class="sig-prompt"><summary>AI에게 보낸 프롬프트 보기 <span class="sig-meta">(' + (sys.length + user.length).toLocaleString() + '자)</span></summary>'
      + '<div class="sig-prompt-label">시스템 지시</div><pre>' + esc(sys) + '</pre>'
      + '<div class="sig-prompt-label">입력 데이터</div><pre>' + esc(user) + '</pre></details>';
  }

  // 백그라운드 해석 작업을 2초마다 조회한다. 진행 단계 문구와 프롬프트를 로딩 영역에 반영한다.
  function pollSignalJob(jobId, onDone, onError) {
    var timer = null, tries = 0;
    function tick() {
      if (observedSignalJob !== jobId) return;
      tries++;
      api('/api/signal-jobs/' + jobId).then(function (job) {
        if (observedSignalJob !== jobId) return;
        var stageEl = document.getElementById('sigStage');
        if (stageEl && job.stage) stageEl.textContent = job.stage;
        var slot = document.getElementById('sigPromptSlot');
        if (slot && job.prompt && !slot.firstChild) slot.innerHTML = promptHtml(job.prompt);
        if (job.status === 'done') { onDone(job.result); return; }
        if (job.status === 'error' || job.status === 'interrupted') { onError(new Error(job.error || job.stage || '해석에 실패했습니다.')); return; }
        if (tries > 450) { onError(new Error('해석이 15분 넘게 끝나지 않았습니다. 잠시 후 해석 목록을 확인해 주시기 바랍니다.')); return; }
        timer = setTimeout(tick, 2000);
      }).catch(function (err) {
        // 일시적인 네트워크 오류는 몇 번 더 시도한다
        if (tries < 450 && !/찾을 수 없습니다/.test(err.message)) { timer = setTimeout(tick, 3000); return; }
        onError(err);
      });
    }
    timer = setTimeout(tick, 1200);
  }

  function loadingBlockHtml(text) {
    return '<div class="sig-loading"><span class="sig-spin"></span><div><div id="sigStage">' + esc(text) + '</div>'
      + '<div class="sig-meta">AI 해석은 1~2분 걸릴 수 있습니다. 창을 닫아도 작업은 계속되고, 끝나면 해석 목록에 저장됩니다.</div></div></div>'
      + '<div id="sigPromptSlot"></div>';
  }

  function renderSignalResult(it, loading) {
    var prof = it.profile || it;
    var ctx = it.context || null;
    var ai = it.ai || null;
    var mem = prof.membership || {};
    var body = document.getElementById('signalModalBody');
    var html = '<div class="sig-head"><span class="sig-word">' + esc(prof.word) + '</span>'
      + sigBadge(mem.final, '최종') + sigBadge(mem.kem, 'KEM') + sigBadge(mem.kim, 'KIM')
      + '<span class="sig-meta">' + (ctx ? '관련 기사 ' + (ctx.total_docs || 0).toLocaleString() + '건' + (ctx.first_seen ? ' · 처음 등장 ' + esc(ctx.first_seen) : '') : '') + '</span>'
      + (it.id ? '<span class="sig-actions"><a class="btn" href="/api/projects/' + projectId + '/interpretations/' + it.id + '/export">보고서(.md)</a><button class="btn" type="button" data-rerun="' + escAttr(prof.word) + '">다시 분석</button></span>' : '')
      + '</div>';
    html += signalChartSvg(prof);
    html += '<div class="sig-section"><h4>기간별 신호 단계</h4>' + signalTimelineHtml(prof, ctx) + '</div>';

    if (loading) html += loadingBlockHtml(typeof loading === 'string' ? loading : '해석을 준비하고 있습니다');
    if (ai) {
      html += '<div class="sig-section"><h4>AI 해석</h4>'
        + (ai.headline ? '<div class="sig-headline">' + esc(ai.headline) + '</div>' : '')
        + '<div>' + esc(ai.summary) + '</div>'
        + (ai.transition ? '<div class="sig-transition">맥락 이동 · ' + esc(ai.transition) + '</div>' : '') + '</div>';
      var aiPh = {}; (ai.phases || []).forEach(function (p) { aiPh[p.id] = p; });
      var ctxPh = {}; ((ctx && ctx.phases) || []).forEach(function (p) { ctxPh[p.id] = p; });
      html += '<div class="sig-section"><h4>국면별 맥락</h4><div class="sig-phases">' + (prof.phases || []).map(function (ph) {
        var p = aiPh[ph.id] || {}, c = ctxPh[ph.id] || {};
        return '<div class="sig-phase ' + ph.stage + '"><div class="sig-phase-head"><b>' + esc(ph.range) + '</b>' + sigBadge(ph.stage) + (c.docs != null ? '<span class="sig-meta">기사 ' + c.docs + '건</span>' : '') + '</div>'
          + (p.context ? '<div>' + esc(p.context) + '</div>' : '<div class="sig-meta">이 국면에 대한 AI 서술이 없습니다.</div>')
          + '<div class="sig-terms">' + termChips(p.key_terms && p.key_terms.length ? p.key_terms : (c.terms || []).slice(0, 8), true) + '</div>'
          + evidenceHtml(p.evidence, ctx && ctx.snippets, prof.word) + '</div>';
      }).join('') + '</div></div>';
      html += '<div class="sig-section sig-grid2">'
        + '<div class="sig-box"><h5>신호를 키운 계기</h5>' + ((ai.drivers || []).length ? '<ul>' + ai.drivers.map(function (d) { return '<li>' + esc(d) + '</li>'; }).join('') + '</ul>' : '<div class="sig-meta">-</div>') + '</div>'
        + '<div class="sig-box"><h5>앞으로 주목할 점</h5><div>' + esc(ai.outlook || '-') + '</div>'
        + ((ai.watch_terms || []).length ? '<div class="sig-terms">' + termChips(ai.watch_terms, true) + '</div>' : '') + '</div></div>';
      if (ai.caveats) html += '<div class="sig-caveat">해석의 한계 · ' + esc(ai.caveats) + '</div>';
    }
    if (it.ai_error) html += '<div class="sig-err">' + esc(it.ai_error) + '</div>';
    if (!loading && it.llm) html += llmUsedHtml(it.llm);
    if (!loading && it.prompt) html += '<div class="sig-section">' + promptHtml(it.prompt) + '</div>';
    if (ctx && ctx.by_period && Object.keys(ctx.by_period).length) {
      html += '<details class="sig-section"><summary style="cursor:pointer;font-weight:700">기간별 연관어 자세히 보기</summary><table class="sig-table" style="margin-top:8px"><thead><tr><th>기간</th><th>기사</th><th>이 기간에 두드러진 연관어 (파란색: 처음 나타남)</th></tr></thead><tbody>'
        + (prof.series || []).map(function (r) {
          var b = ctx.by_period[r.period] || { docs: 0, terms: [] };
          return '<tr><td>' + esc(r.label) + '</td><td>' + b.docs + '</td><td><div class="sig-terms" style="margin:0">' + termChips(b.terms, true) + '</div></td></tr>';
        }).join('') + '</tbody></table></details>';
    }
    body.innerHTML = html;
    body.querySelectorAll('[data-sigword]').forEach(function (el) {
      el.addEventListener('click', function () { runSignalAnalysis(el.getAttribute('data-sigword')); });
    });
    body.querySelectorAll('[data-rerun]').forEach(function (el) {
      el.addEventListener('click', function () { runSignalAnalysis(el.getAttribute('data-rerun')); });
    });
  }

  function runSignalAnalysis(word) {
    word = String(word || '').trim();
    // 안내는 버튼 바로 아래(#sigWordStatus)에 띄운다 — 예전엔 아래쪽 키워드 해석 상태칸에 나와 보이지 않았고,
    // 빈 입력은 아무 반응이 없었다.
    var st = document.getElementById('sigWordStatus') || document.getElementById('interpretStatus');
    if (signalBusy) return;
    if (!word) {
      st.textContent = '해석할 단어를 입력하거나 그래프에서 단어를 선택해 주시기 바랍니다.'; st.className = 'modal-status sig-word-status err';
      var inp = document.getElementById('sigWordInput'); if (inp) inp.focus();
      return;
    }
    if (!graphHasWord(word)) {
      st.textContent = "'" + word + "'은(는) 이 분석 결과에 없는 단어입니다."; st.className = 'modal-status sig-word-status err';
      return;
    }
    st.textContent = ''; st.className = 'modal-status sig-word-status';
    signalBusy = true;
    openSignalModal("'" + word + "' 신호 해석");
    var body = document.getElementById('signalModalBody');
    body.innerHTML = loadingBlockHtml('기간별 수치를 불러오는 중...');
    var fail = function (err) {
      signalBusy = false;
      var ld = body.querySelector('.sig-loading'); if (ld) ld.remove();
      body.insertAdjacentHTML('beforeend', '<div class="sig-err">' + esc(err.message || String(err)) + '</div>');
    };
    api('/api/projects/' + projectId + '/signal-profile?word=' + encodeURIComponent(word)).then(function (prof) {
      // 프롬프트 영역을 보존한 채 위쪽 수치 화면만 먼저 그린다
      if (!signalBusy) return;
      var slot = document.getElementById('sigPromptSlot');
      var keep = slot ? slot.innerHTML : '';
      var stageEl = document.getElementById('sigStage');
      renderSignalResult({ profile: prof }, stageEl ? stageEl.textContent : true);
      if (keep) document.getElementById('sigPromptSlot').innerHTML = keep;
    }).catch(function () { });
    postJson('/api/projects/' + projectId + '/signal-ai', { word: word }).then(function (res) {
      loadInterpretations();
      if (window.KNPULLMActivity) KNPULLMActivity.refresh();
      observedSignalJob = res.job_id;
      pollSignalJob(res.job_id, function (it) {
        signalBusy = false;
        renderSignalResult(it, false);
        loadInterpretations();
      }, fail);
    }).catch(fail);
  }

  function renderGroupResult(it) {
    var ai = it.ai || {};
    var snippets = it.snippets || [];
    var items = {}; (it.items || []).forEach(function (x) { items[x.word] = x; });
    var html = '<div class="sig-head"><span class="sig-word">' + esc((it.keywords || [''])[0]) + '</span>'
      + '<span class="sig-meta">' + (it.words || []).length + '개 단어</span>'
      + (it.id ? '<span class="sig-actions"><a class="btn" href="/api/projects/' + projectId + '/interpretations/' + it.id + '/export">보고서(.md)</a></span>' : '') + '</div>';
    if (ai.summary) html += '<div class="sig-headline" style="font-size:15px;font-weight:700">' + esc(ai.summary) + '</div>';
    if ((ai.priority || []).length) {
      html += '<div class="sig-section"><h4>가장 주목할 단어</h4><div class="sig-phases">' + ai.priority.map(function (p) {
        return '<div class="sig-box"><h5><button type="button" class="sig-term" data-sigword="' + escAttr(p.word) + '">' + esc(p.word) + ' 신호 해석 →</button></h5>' + esc(p.reason) + '</div>';
      }).join('') + '</div></div>';
    }
    html += '<div class="sig-section"><h4>떠오르는 이슈</h4><div class="sig-grid2">' + (ai.themes || []).map(function (t) {
      return '<div class="sig-box sig-theme"><h5><span>' + esc(t.name) + '</span><span class="sig-meta">' + t.words.length + '개</span></h5>'
        + '<div>' + esc(t.description) + '</div><div class="sig-terms">' + termChips(t.words, true) + '</div>' + evidenceHtml(t.evidence, snippets) + '</div>';
    }).join('') + '</div></div>';
    if ((ai.unassigned || []).length) html += '<div class="sig-section"><h4>테마에 묶이지 않은 단어</h4><div class="sig-terms">' + termChips(ai.unassigned, true) + '</div></div>';
    if ((ai.not_in_source || []).length) html += '<div class="sig-section"><h4>원본 기사에서 찾지 못한 단어</h4><div class="hint">첨부한 원본 CSV에 이 단어가 들어간 기사가 없어 AI 해석에서 제외했습니다. 원본이 분석 데이터와 같은지 확인해 보시기 바랍니다.</div><div class="sig-terms">' + termChips(ai.not_in_source, false) + '</div></div>';
    html += '<details class="sig-section"><summary style="cursor:pointer;font-weight:700">단어별 요약 보기</summary><table class="sig-table" style="margin-top:8px"><thead><tr><th>단어</th><th>기사</th><th>처음</th><th>정점</th><th>연관어</th></tr></thead><tbody>'
      + (it.items || []).map(function (x) {
        return '<tr><td><button type="button" class="sig-term" data-sigword="' + escAttr(x.word) + '">' + esc(x.word) + '</button></td><td>' + x.docs + '</td><td>' + esc(x.first || '-') + '</td><td>' + esc(x.peak || '-') + '</td><td>' + esc((x.terms || []).join(', ')) + '</td></tr>';
      }).join('') + '</tbody></table></details>';
    if (ai.caveats) html += '<div class="sig-caveat">해석의 한계 · ' + esc(ai.caveats) + '</div>';
    if (it.ai_error) html += '<div class="sig-err">' + esc(it.ai_error) + '</div>';
    if (it.llm) html += llmUsedHtml(it.llm);
    if (it.prompt) html += '<div class="sig-section">' + promptHtml(it.prompt) + '</div>';
    var body = document.getElementById('signalModalBody');
    body.innerHTML = html;
    body.querySelectorAll('[data-sigword]').forEach(function (el) {
      el.addEventListener('click', function () { runSignalAnalysis(el.getAttribute('data-sigword')); });
    });
  }

  function runGroupAnalysis() {
    var st = document.getElementById('interpretStatus');
    if (!hasSource) { st.textContent = '신호군 해석에는 원본 CSV가 필요합니다. 먼저 원본을 첨부해 주시기 바랍니다.'; st.className = 'modal-status err'; return; }
    if (signalBusy) return;
    var basis = document.getElementById('sigGroupBasis').value;
    var signal = document.getElementById('sigGroupSignal').value;
    signalBusy = true;
    openSignalModal('신호군 종합 해석');
    var body = document.getElementById('signalModalBody');
    body.innerHTML = loadingBlockHtml('신호군 해석을 준비하고 있습니다');
    var fail = function (err) {
      signalBusy = false;
      var ld = body.querySelector('.sig-loading'); if (ld) ld.remove();
      body.insertAdjacentHTML('afterbegin', '<div class="sig-err">' + esc(err.message || String(err)) + '</div>');
    };
    postJson('/api/projects/' + projectId + '/signal-group-ai', { basis: basis, signal: signal }).then(function (res) {
      loadInterpretations();
      if (window.KNPULLMActivity) KNPULLMActivity.refresh();
      observedSignalJob = res.job_id;
      pollSignalJob(res.job_id, function (it) {
        signalBusy = false;
        renderGroupResult(it);
        loadInterpretations();
      }, fail);
    }).catch(fail);
  }

  function fillSignalWordList() {
    var dl = document.getElementById('sigWordList');
    if (!dl || !graph) return;
    var words = Object.keys((graph.dov && graph.dov.coordinates) || {});
    dl.innerHTML = words.slice(0, 2000).map(function (w) { return '<option value="' + escAttr(w) + '">'; }).join('');
  }

  // ---------------------------------------------------------------
  // PNG 내보내기
  // ---------------------------------------------------------------
  var exportSelection = new Set(), exportPreviewUrl = null, exportRequest = 0;
  var exportAbort = null, exportTimer = null, exportInitialized = false;

  var previewControllers = {}, saveSnapshot = null, saveProjectId = null;
  var saveUrl = null, saveRequest = 0, saveAbort = null, saveTimer = null;
  var cropRegion = {x:.15, y:.15, width:.7, height:.7}, cropSelecting = true;

  // Each preview has its own transform; zoom never changes export coordinates.
  function createGraphPreview(key, stageId, imageId, contentId) {
    var stage = document.getElementById(stageId), image = document.getElementById(imageId);
    var content = contentId ? document.getElementById(contentId) : image;
    var state = {zoom:1, x:0, y:0, width:1, height:1}, drag = null, pointers = new Map(), pinch = null;
    function apply() {
      // Resize the SVG itself so the browser rasterizes at the displayed resolution.
      // Scaling a composited thumbnail instead makes vector labels look pixelated.
      content.style.width = (state.width * state.zoom) + 'px';
      content.style.height = (state.height * state.zoom) + 'px';
      content.style.transform = 'translate(' + state.x + 'px,' + state.y + 'px)';
      document.getElementById(key + 'ZoomRange').value = Math.round(state.zoom * 100);
      document.getElementById(key + 'ZoomValue').textContent = Math.round(state.zoom * 100) + '%';
    }
    function fit() {
      if (!image.naturalWidth || !stage.clientWidth || !stage.clientHeight) return;
      var ratio = Math.min(stage.clientWidth / image.naturalWidth, stage.clientHeight / image.naturalHeight) * .96;
      state.width = image.naturalWidth * ratio; state.height = image.naturalHeight * ratio;
      state.zoom = 1; state.x = (stage.clientWidth - state.width) / 2; state.y = (stage.clientHeight - state.height) / 2; apply();
    }
    function zoom(value, x, y) {
      var next = Math.max(.25, Math.min(16, value));
      if (x == null) x = stage.clientWidth / 2;
      if (y == null) y = stage.clientHeight / 2;
      state.x = x - (x - state.x) * next / state.zoom;
      state.y = y - (y - state.y) * next / state.zoom; state.zoom = next; apply();
    }
    function position(e) {
      var r = stage.getBoundingClientRect();
      return {x:Math.max(0, Math.min(1, (e.clientX - r.left - state.x) / (state.width * state.zoom))),
        y:Math.max(0, Math.min(1, (e.clientY - r.top - state.y) / (state.height * state.zoom)))};
    }
    stage.addEventListener('wheel', function (e) {
      e.preventDefault(); var r = stage.getBoundingClientRect();
      zoom(state.zoom * (window.KNPUZoom ? KNPUZoom.wheelFactor(e) : Math.exp(-e.deltaY * .0007)), e.clientX - r.left, e.clientY - r.top);
    }, {passive:false});
    var gestureZoom = 1;
    stage.addEventListener('gesturestart', function (e) { e.preventDefault(); gestureZoom = state.zoom; });
    stage.addEventListener('gesturechange', function (e) { e.preventDefault(); zoom(gestureZoom * e.scale); });
    stage.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault(); stage.setPointerCapture(e.pointerId); pointers.set(e.pointerId, {x:e.clientX, y:e.clientY});
      if (pointers.size === 2) { if(drag && drag.type==='crop'){cropRegion=drag.region;drawCropBox();queueSavePreview();} drag = null; var pts = Array.from(pointers.values()); pinch = {distance:Math.hypot(pts[1].x-pts[0].x,pts[1].y-pts[0].y),zoom:state.zoom}; return; }
      var handle = e.target.dataset.cropHandle;
      if (key === 'crop' && cropMode() && (cropSelecting || handle)) {
        var p = position(e);
        drag = {type:'crop', start:p, region:Object.assign({},cropRegion), handle:handle,
          move:!handle && e.target.closest('#graphCropBox')};
        if (!handle && !drag.move) { cropRegion = {x:p.x,y:p.y,width:.005,height:.005}; drawCropBox(); }
        invalidateSavePreview();
      } else drag = {type:'pan', x:e.clientX, y:e.clientY, origX:state.x, origY:state.y};
    });
    stage.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if (pinch && pointers.size === 2) {
        var pts=Array.from(pointers.values()),r=stage.getBoundingClientRect();
        zoom(pinch.zoom * Math.hypot(pts[1].x-pts[0].x,pts[1].y-pts[0].y) / Math.max(1,pinch.distance), (pts[0].x+pts[1].x)/2-r.left, (pts[0].y+pts[1].y)/2-r.top); return;
      }
      if (!drag) return;
      if (drag.type === 'pan') { state.x=drag.origX+e.clientX-drag.x;state.y=drag.origY+e.clientY-drag.y;apply();return; }
      var p=position(e),r=drag.region;
      if (drag.move) {
        cropRegion.x=Math.max(0,Math.min(1-r.width,r.x+p.x-drag.start.x));
        cropRegion.y=Math.max(0,Math.min(1-r.height,r.y+p.y-drag.start.y));
      } else {
        var anchor=drag.handle ? {x:drag.handle.indexOf('w')>=0?r.x+r.width:r.x,y:drag.handle.indexOf('n')>=0?r.y+r.height:r.y} : drag.start;
        var x=Math.min(anchor.x,p.x),y=Math.min(anchor.y,p.y);
        var w=Math.max(.005,Math.abs(p.x-anchor.x)),h=Math.max(.005,Math.abs(p.y-anchor.y));
        cropRegion={x:Math.min(x,1-w),y:Math.min(y,1-h),width:w,height:h};
      }
      drawCropBox();
    });
    function end(e) {
      pointers.delete(e.pointerId); if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
      if (drag && drag.type==='crop') queueSavePreview();
      drag=null;pinch=null;
    }
    stage.addEventListener('pointerup',end);stage.addEventListener('pointercancel',end);
    image.addEventListener('load',fit);
    document.getElementById(key+'ZoomRange').addEventListener('input',function(e){zoom(Number(e.target.value)/100);});
    document.querySelectorAll('[data-preview-zoom^="'+key+':"]').forEach(function(btn){btn.onclick=function(){zoom(state.zoom*(btn.dataset.previewZoom.endsWith('+')?1.25:.8));};});
    document.querySelector('[data-preview-fit="'+key+'"]').onclick=fit;
    new ResizeObserver(fit).observe(stage);
    return {fit:fit,zoom:zoom,state:state};
  }

  function cropMode() { return document.querySelector('input[name="graphSaveMode"]:checked').value === 'crop'; }
  function drawCropBox() {
    var box=document.getElementById('graphCropBox');box.hidden=!cropMode();
    box.style.left=(cropRegion.x*100)+'%';box.style.top=(cropRegion.y*100)+'%';
    box.style.width=(cropRegion.width*100)+'%';box.style.height=(cropRegion.height*100)+'%';
    document.getElementById('graphOutsideOption').hidden=!cropMode();
    document.getElementById('graphCropSelect').hidden=!cropMode();
    document.getElementById('graphCropReset').hidden=!cropMode();
    document.getElementById('cropPreviewStage').classList.toggle('selecting',cropMode()&&cropSelecting);
    document.getElementById('graphCropSelect').classList.toggle('primary',cropSelecting);
    document.getElementById('graphCropSelect').textContent=cropSelecting?'영역 선택 중 · 이동 모드로':'영역 선택';
    document.getElementById('graphCropHint').textContent=cropMode()
      ? '드래그로 영역을 그리거나 선택 상자·모서리를 이동해 주시기 바랍니다. 이동 모드에서는 그래프를 끌 수 있습니다. 영역 밖 단어는 방향별 여백에 묶어 표시됩니다.'
      : '전체 그래프가 저장됩니다. 확대 배율은 저장 범위에 영향을 주지 않습니다.';
  }
  function invalidateSavePreview() {
    document.getElementById('graphSaveDownload').disabled=true;
    document.getElementById('graphSaveImage').hidden=true;
    document.getElementById('graphSaveStatus').textContent='저장 미리보기를 갱신하고 있습니다…';
    ++saveRequest; if(saveAbort)saveAbort.abort();
  }
  function queueSavePreview() {
    invalidateSavePreview();clearTimeout(saveTimer);saveTimer=setTimeout(renderSavePreview,350);
  }
  function renderSavePreview() {
    if(!document.getElementById('graphSaveDialog').open)return;
    invalidateSavePreview(); var id=saveRequest;
    var options=Object.assign({},saveSnapshot,{format:'png'});
    if(cropMode()){options.crop=Object.assign({},cropRegion);options.include_outside_words=document.getElementById('graphOutsideWords').checked;}
    saveAbort=new AbortController();
    fetch('/api/projects/'+encodeURIComponent(saveProjectId)+'/graph/export',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options),signal:saveAbort.signal
    }).then(function(res){if(!res.ok)return readJson(res);return res.blob();}).then(function(blob){
      if(id!==saveRequest||!document.getElementById('graphSaveDialog').open)return;
      if(saveUrl)URL.revokeObjectURL(saveUrl);saveUrl=URL.createObjectURL(blob);
      var image=document.getElementById('graphSaveImage');
      image.onload=function(){if(id!==saveRequest)return;image.hidden=false;document.getElementById('graphSaveDownload').disabled=false;
        document.getElementById('graphSaveStatus').textContent=image.naturalWidth+' × '+image.naturalHeight+' px · 이 미리보기 그대로 저장됩니다.';};
      image.onerror=function(){if(id===saveRequest)document.getElementById('graphSaveStatus').textContent='미리보기 이미지를 불러오지 못했습니다.';};
      image.src=saveUrl;
    }).catch(function(err){if(id===saveRequest&&err.name!=='AbortError')document.getElementById('graphSaveStatus').textContent=err.message;});
  }
  function openGraphSave() {
    clearTimeout(exportTimer);
    var status=document.getElementById('graphExportStatus');
    try{saveSnapshot=exportOptions('png');}catch(err){status.textContent=err.message;return;}
    if(!saveSnapshot)return;
    if(!exportPreviewUrl){status.textContent='미리보기가 완성된 뒤 저장 범위를 선택해 주시기 바랍니다.';return;}
    saveProjectId=projectId;
    var dialog=document.getElementById('graphSaveDialog');
    document.querySelector('input[name="graphSaveMode"][value="full"]').checked=true;
    document.getElementById('graphOutsideWords').checked=false;
    cropRegion={x:.15,y:.15,width:.7,height:.7};cropSelecting=true;
    document.getElementById('graphCropSource').src=exportPreviewUrl;
    dialog.showModal();drawCropBox();previewControllers.crop.fit();renderSavePreview();
  }
  function initGraphSave() {
    previewControllers.export=createGraphPreview('export','exportPreviewStage','graphExportImage');
    previewControllers.crop=createGraphPreview('crop','cropPreviewStage','graphCropSource','cropPreviewContent');
    previewControllers.result=createGraphPreview('result','resultPreviewStage','graphSaveImage');
    var dialog=document.getElementById('graphSaveDialog');
    document.getElementById('graphSaveClose').onclick=function(){dialog.close();};
    dialog.addEventListener('close',function(){if(dialog.open)return;++saveRequest;clearTimeout(saveTimer);if(saveAbort)saveAbort.abort();if(saveUrl){URL.revokeObjectURL(saveUrl);saveUrl=null;}document.getElementById('graphExportSave').focus();});
    document.querySelectorAll('input[name="graphSaveMode"]').forEach(function(el){el.onchange=function(){drawCropBox();queueSavePreview();};});
    document.getElementById('graphOutsideWords').onchange=queueSavePreview;
    document.getElementById('graphCropSelect').onclick=function(){cropSelecting=!cropSelecting;drawCropBox();};
    document.getElementById('graphCropReset').onclick=function(){cropRegion={x:.15,y:.15,width:.7,height:.7};drawCropBox();queueSavePreview();};
    document.getElementById('graphSaveDownload').onclick=function(){
      if(!saveUrl||this.disabled)return;
      var link=document.createElement('a');link.href=saveUrl;
      link.download=(saveSnapshot.kind==='dov'?'KEM_graph':'KIM_graph')+(cropMode()?'_crop':'')+'.png';
      document.body.appendChild(link);link.click();link.remove();
      document.getElementById('graphSaveStatus').textContent='PNG를 저장했습니다.';
    };
  }

  function exportOptions(format) {
    var form = document.getElementById('graphExportForm');
    if (!form.reportValidity()) return null;
    var options = {format: format, words: Array.from(exportSelection)};
    ['kind', 'background', 'foreground'].forEach(function (key) { options[key] = form.elements[key].value; });
    ['width', 'height', 'font_size', 'dot_size', 'label_size', 'tick_size', 'dpi'].forEach(function (key) { options[key] = Number(form.elements[key].value); });
    var pixels = Math.round(options.width * options.dpi) * Math.round(options.height * options.dpi);
    document.getElementById('graphExportResolution').textContent = Math.round(options.width * options.dpi) + ' × ' + Math.round(options.height * options.dpi) + ' px';
    if (pixels > 36000000) throw new Error('이미지는 최대 3,600만 픽셀입니다. 크기나 DPI를 줄여 주시기 바랍니다.');
    if (!options.words.length) throw new Error('표시할 단어를 하나 이상 선택해 주시기 바랍니다.');
    return options;
  }

  var wordDraft = new Set(), wordGroups = {};
  function pickerWords(key) {
    var query = document.getElementById('graphWordSearch').value.trim().toLowerCase();
    return (key ? wordGroups[key] : SIGNAL_KEYS.flatMap(function (k) { return wordGroups[k]; }))
      .filter(function (word) { return word.toLowerCase().includes(query); });
  }
  function updateWordPickerCounts() {
    SIGNAL_KEYS.forEach(function (key) {
      var words = pickerWords(key), selected = words.filter(function (w) { return wordDraft.has(w); }).length;
      var box = document.querySelector('[data-word-group="' + key + '"]');
      box.checked = words.length > 0 && selected === words.length;
      box.indeterminate = selected > 0 && selected < words.length;
      box.disabled = !words.length;
      box.parentNode.querySelector('small').textContent = wordGroups[key].filter(function (w) { return wordDraft.has(w); }).length + ' / ' + wordGroups[key].length;
    });
    document.getElementById('graphWordCount').textContent = wordDraft.size + ' / ' + SIGNAL_KEYS.reduce(function (n, k) { return n + wordGroups[k].length; }, 0) + '개 선택';
    document.getElementById('graphWordApply').disabled = !wordDraft.size;
  }
  function renderWordPicker() {
    document.getElementById('graphWordGroups').innerHTML = SIGNAL_KEYS.map(function (key) {
      var words = pickerWords(key);
      return '<section class="graph-word-group"><label class="graph-word-group-head"><input type="checkbox" data-word-group="' + key + '">' + SIGNAL_LABEL[key] + '<small></small></label><div class="graph-word-grid">' +
        (words.length ? words.map(function (word) { return '<label><input type="checkbox" data-picker-word="' + escAttr(word) + '"' + (wordDraft.has(word) ? ' checked' : '') + '><span>' + esc(word) + '</span></label>'; }).join('') : '<span class="empty">해당 단어가 없습니다.</span>') + '</div></section>';
    }).join('');
    updateWordPickerCounts();
  }
  function initGraphWordPicker() {
    var dialog = document.getElementById('graphWordDialog');
    document.getElementById('graphExportWordPicker').onclick = function () {
      var section = graph[document.getElementById('graphExportForm').elements.kind.value];
      wordDraft = new Set(exportSelection);
      SIGNAL_KEYS.forEach(function (key) { wordGroups[key] = []; });
      Object.keys(section.coordinates).sort().forEach(function (word) {
        var xy = section.coordinates[word];
        wordGroups[quadrantOf(xy[0], xy[1], section.axis[0], section.axis[1])].push(word);
      });
      document.getElementById('graphWordSearch').value = '';
      renderWordPicker(); dialog.showModal();
    };
    document.getElementById('graphWordSearch').oninput = renderWordPicker;
    document.getElementById('graphWordGroups').onchange = function (e) {
      var word = e.target.dataset.pickerWord, group = e.target.dataset.wordGroup;
      if (word !== undefined) { if (e.target.checked) wordDraft.add(word); else wordDraft.delete(word); updateWordPickerCounts(); }
      else if (group) { pickerWords(group).forEach(function (w) { if (e.target.checked) wordDraft.add(w); else wordDraft.delete(w); }); renderWordPicker(); }
    };
    ['All', 'None'].forEach(function (action) {
      document.getElementById('graphWord' + action).onclick = function () {
        pickerWords().forEach(function (w) { if (action === 'All') wordDraft.add(w); else wordDraft.delete(w); }); renderWordPicker();
      };
    });
    ['Close', 'Cancel'].forEach(function (action) { document.getElementById('graphWord' + action).onclick = function () { dialog.close(); }; });
    document.getElementById('graphWordApply').onclick = function () {
      if (!wordDraft.size) return;
      exportSelection = new Set(wordDraft); exportWordList(); dialog.close(); queueExportPreview();
    };
    dialog.addEventListener('close', function () { if (!dialog.open) document.getElementById('graphExportWordPicker').focus(); });
  }

  function exportWordList() {
    var kind = document.getElementById('graphExportForm').elements.kind.value;
    var section = graph[kind] || {}, coords = section.coordinates || {};
    var query = document.getElementById('graphExportSearch').value.trim().toLowerCase();
    var html = '';
    SIGNAL_KEYS.forEach(function (key) {
      var words = Object.keys(coords).sort().filter(function (word) {
        return quadrantOf(coords[word][0], coords[word][1], section.axis[0], section.axis[1]) === key && word.toLowerCase().indexOf(query) >= 0;
      });
      if (!words.length) return;
      html += '<details open><summary>' + SIGNAL_LABEL[key] + '</summary>';
      words.forEach(function (word) { html += '<label><input type="checkbox" data-export-word="' + escAttr(word) + '"' + (exportSelection.has(word) ? ' checked' : '') + '><span>' + esc(word) + '</span></label>'; });
      html += '</details>';
    });
    document.getElementById('graphExportWords').innerHTML = html;
    document.getElementById('graphExportCount').textContent = exportSelection.size + ' / ' + Object.keys(coords).length;
  }

  function selectExportWords(visibleOnly) {
    var kind = document.getElementById('graphExportForm').elements.kind.value;
    var section = graph[kind] || {}, coords = section.coordinates || {};
    exportSelection = new Set(Object.keys(coords).filter(function (word) {
      return !visibleOnly || (!hiddenWords[word] && groupVisible[quadrantOf(coords[word][0], coords[word][1], section.axis[0], section.axis[1])]);
    }));
    exportWordList();
  }

  function requestExport(format) {
    var options, status = document.getElementById('graphExportStatus');
    try { options = exportOptions(format); } catch (err) { status.textContent = err.message; return; }
    if (!options) return;
    var id = ++exportRequest, targetProject = projectId;
    if (exportAbort) exportAbort.abort();
    exportAbort = new AbortController();
    var save = document.getElementById('graphExportSave');
    save.disabled = true;
    status.textContent = format === 'png' ? 'PNG를 생성하고 있습니다…' : '미리보기를 그리고 있습니다…';
    fetch('/api/projects/' + encodeURIComponent(targetProject) + '/graph/export', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(options), signal: exportAbort.signal
    }).then(function (res) {
      if (!res.ok) return readJson(res);
      return res.blob();
    }).then(function (blob) {
      if (id !== exportRequest || !document.getElementById('graphExportDialog').open) return;
      if (format === 'svg') {
        if (exportPreviewUrl) URL.revokeObjectURL(exportPreviewUrl);
        exportPreviewUrl = URL.createObjectURL(blob);
        var image = document.getElementById('graphExportImage'); image.src = exportPreviewUrl; image.hidden = false;
        status.textContent = '미리보기가 갱신되었습니다.';
      } else {
        var url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url; link.download = options.kind === 'dov' ? 'KEM_graph.png' : 'KIM_graph.png';
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        status.textContent = 'PNG를 저장했습니다.';
      }
    }).catch(function (err) { if (id === exportRequest && err.name !== 'AbortError') status.textContent = err.message; })
      .finally(function () { if (id === exportRequest) save.disabled = false; });
  }

  function queueExportPreview() {
    document.getElementById('graphExportSave').disabled = true;
    clearTimeout(exportTimer);
    exportTimer = setTimeout(function () { requestExport('svg'); }, 500);
  }

  function exportPlotPng() {
    if (!graph || !projectId) { toast('프로젝트를 먼저 선택해 주시기 바랍니다.'); return; }
    var dialog = document.getElementById('graphExportDialog'), form = document.getElementById('graphExportForm');
    if (!exportInitialized) {
      exportInitialized = true;
      initGraphSave();
      initGraphWordPicker();
      document.getElementById('graphExportClose').onclick = function () { dialog.close(); };
      dialog.addEventListener('click', function (e) { if (e.target === dialog) { var r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close(); } });
      dialog.addEventListener('close', function () {
        if (dialog.open) return;
        ++exportRequest; clearTimeout(exportTimer); if (exportAbort) exportAbort.abort();
        if (exportPreviewUrl) { URL.revokeObjectURL(exportPreviewUrl); exportPreviewUrl = null; }
        document.getElementById('graphExportImage').hidden = true;
        document.getElementById('graphExportSave').disabled = false;
        document.getElementById('btnExportPng').focus();
      });
      form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(exportTimer); requestExport('svg'); });
      form.addEventListener('change', function (e) {
        if (e.target.dataset.exportWord !== undefined) {
          if (e.target.checked) exportSelection.add(e.target.dataset.exportWord); else exportSelection.delete(e.target.dataset.exportWord);
          document.getElementById('graphExportCount').textContent = exportSelection.size + ' / ' + Object.keys(graph[form.elements.kind.value].coordinates).length;
        } else if (e.target.name === 'kind') selectExportWords(false);
        if (e.target.name || e.target.dataset.exportWord !== undefined) queueExportPreview();
      });
      document.getElementById('graphExportSearch').oninput = exportWordList;
      document.getElementById('graphExportAll').onclick = function () { selectExportWords(false); queueExportPreview(); };
      document.getElementById('graphExportNone').onclick = function () { exportSelection.clear(); exportWordList(); queueExportPreview(); };
      document.getElementById('graphExportVisible').onclick = function () { selectExportWords(true); queueExportPreview(); };
      document.getElementById('graphExportDefaults').onclick = function () { var kind = form.elements.kind.value; form.reset(); form.elements.kind.value = kind; selectExportWords(false); queueExportPreview(); };
      document.getElementById('graphExportSave').onclick = openGraphSave;
    }
    form.elements.kind.value = currentPlotTab;
    document.getElementById('graphExportSearch').value = '';
    selectExportWords(true);
    dialog.showModal(); requestExport('svg');
  }

  // ---------------------------------------------------------------
  // 모바일 드로어 / 우클릭 메뉴 / 레일 리사이즈
  // ---------------------------------------------------------------
  var RAIL_MIN_WIDTH = 220, RAIL_MAX_WIDTH = 440, RAIL_DEFAULT_WIDTH = 256;
  var mobileQuery = window.matchMedia('(max-width:1100px)');

  function closeMobileDrawers() {
    document.getElementById('rail').classList.remove('mobile-open');
    document.getElementById('side').classList.remove('mobile-open');
    document.getElementById('mobileBackdrop').classList.remove('show');
  }
  function openMobileDrawer(id) {
    closeMobileDrawers();
    document.getElementById(id).classList.add('mobile-open');
    document.getElementById('mobileBackdrop').classList.add('show');
  }

  var ctxMenuProject = null, ctxMenuItem = null;
  function closeRailCtxMenu() {
    document.getElementById('railCtxMenu').hidden = true;
    ctxMenuProject = null; ctxMenuItem = null;
  }
  function openRailCtxMenu(x, y, p, item) {
    var menu = document.getElementById('railCtxMenu');
    ctxMenuProject = p; ctxMenuItem = item;
    menu.hidden = false; menu.style.left = '-9999px'; menu.style.top = '-9999px';
    var pad = 8, mw = menu.offsetWidth, mh = menu.offsetHeight;
    var left = Math.max(pad, Math.min(x, window.innerWidth - mw - pad));
    var top = Math.max(pad, Math.min(y, window.innerHeight - mh - pad));
    menu.style.left = left + 'px'; menu.style.top = top + 'px';
  }

  function onPlotResize() {
    if (!graph) return;
    buildPlotSkeleton();
    applyTransform();
    applyVisibility();
    if (currentDetailWord) drawTraceOverlay(currentDetailWord);
  }

  function bindEvents() {
    var rail = document.getElementById('rail');
    var toggle = document.getElementById('railToggle');
    var resizerDblReset = function () { };

    var collapsed = localStorage.getItem('kv_rail_collapsed') === '1';
    var savedWidth = parseInt(localStorage.getItem('kv_rail_width'), 10);
    if (!savedWidth || isNaN(savedWidth)) savedWidth = RAIL_DEFAULT_WIDTH;
    savedWidth = Math.max(RAIL_MIN_WIDTH, Math.min(RAIL_MAX_WIDTH, savedWidth));
    if (!mobileQuery.matches) {
      if (!collapsed) rail.style.width = savedWidth + 'px';
      rail.classList.toggle('collapsed', collapsed);
    }

    toggle.addEventListener('click', function () {
      if (mobileQuery.matches) { closeMobileDrawers(); return; }
      var isCollapsed = rail.classList.toggle('collapsed');
      localStorage.setItem('kv_rail_collapsed', isCollapsed ? '1' : '0');
      if (!isCollapsed) rail.style.width = savedWidth + 'px';
      setTimeout(onPlotResize, 200);
    });

    // 사이드바 기본 폭으로 (UnivDash의 폭 초기화 버튼과 같은 동작)
    document.getElementById('railReset').addEventListener('click', function () {
      if (mobileQuery.matches) return;
      savedWidth = RAIL_DEFAULT_WIDTH;
      rail.classList.remove('collapsed');
      rail.style.width = savedWidth + 'px';
      localStorage.setItem('kv_rail_width', String(savedWidth));
      localStorage.setItem('kv_rail_collapsed', '0');
      setTimeout(onPlotResize, 200);
    });
    resizerDblReset = function () { document.getElementById('railReset').click(); };

    document.getElementById('mobileRailBtn').addEventListener('click', function () { openMobileDrawer('rail'); });
    // 오른쪽 패널: 휴대폰에서는 서랍, 데스크톱에서는 UnivDash처럼 접기(세로 막대)·너비 조절·기본 폭
    if (window.KNPUSide) {
      window.KNPUSide.right({
        key: 'kemkim_side', defaultWidth: 360, min: 300, max: 640, label: 'KEMKIM 패널',
        onChange: function () { setTimeout(onPlotResize, 60); },
      });
    }
    document.getElementById('mobileSideBtn').addEventListener('click', function () { openMobileDrawer('side'); });
    document.getElementById('sideCloseBtn').addEventListener('click', closeMobileDrawers);
    document.getElementById('mobileBackdrop').addEventListener('click', closeMobileDrawers);

    var mqHandler = function () {
      rail.classList.remove('collapsed');
      rail.style.width = mobileQuery.matches ? '' : savedWidth + 'px';
      closeMobileDrawers();
      setTimeout(onPlotResize, 250);
    };
    if (mobileQuery.addEventListener) mobileQuery.addEventListener('change', mqHandler);
    else mobileQuery.addListener(mqHandler);

    var resizer = document.getElementById('railResizer');
    resizer.title = '드래그해서 너비 조절 · 더블클릭하면 기본 폭';
    resizer.addEventListener('dblclick', function () { resizerDblReset(); });
    var draggingRail = false;
    resizer.addEventListener('mousedown', function (e) {
      if (rail.classList.contains('collapsed') || mobileQuery.matches) return;
      draggingRail = true; rail.classList.add('resizing'); resizer.classList.add('active');
      document.body.style.userSelect = 'none'; e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!draggingRail) return;
      var w = Math.max(RAIL_MIN_WIDTH, Math.min(RAIL_MAX_WIDTH, e.clientX));
      rail.style.width = w + 'px'; savedWidth = w;
    });
    window.addEventListener('mouseup', function () {
      if (!draggingRail) return;
      draggingRail = false; rail.classList.remove('resizing'); resizer.classList.remove('active');
      document.body.style.userSelect = '';
      localStorage.setItem('kv_rail_width', String(savedWidth));
      onPlotResize();
    });

    var ctxMenu = document.getElementById('railCtxMenu');
    ctxMenu.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn || !ctxMenuProject) return;
      var p = ctxMenuProject, item = ctxMenuItem, act = btn.getAttribute('data-act');
      var x = parseInt(ctxMenu.style.left, 10), y = parseInt(ctxMenu.style.top, 10);
      closeRailCtxMenu();
      if (act === 'props') showProjectProperties(p);
      else if (act === 'rename') startRailRename(item, p);
      else if (act === 'move') openMoveFolderMenu(x, y, p);
      else if (act === 'delete') deleteRailProject(p);
    });
    var moveFolderMenu = document.getElementById('moveFolderMenu');
    document.addEventListener('click', function (e) {
      if (!ctxMenu.hidden && !ctxMenu.contains(e.target)) closeRailCtxMenu();
      if (!moveFolderMenu.hidden && !moveFolderMenu.contains(e.target)) closeMoveFolderMenu();
    });
    document.addEventListener('contextmenu', function (e) {
      if (!ctxMenu.hidden && !ctxMenu.contains(e.target) && !e.target.closest('.rail-item')) closeRailCtxMenu();
      if (!moveFolderMenu.hidden && !moveFolderMenu.contains(e.target)) closeMoveFolderMenu();
    });
    window.addEventListener('resize', function () { closeRailCtxMenu(); closeMoveFolderMenu(); onPlotResize(); });
    window.addEventListener('scroll', function () { closeRailCtxMenu(); closeMoveFolderMenu(); }, true);
    window.addEventListener('blur', function () { closeRailCtxMenu(); closeMoveFolderMenu(); });

    document.getElementById('propsModalClose').addEventListener('click', function () { document.getElementById('propsModal').hidden = true; });
    document.getElementById('propsModal').addEventListener('click', function (e) { if (e.target.id === 'propsModal') document.getElementById('propsModal').hidden = true; });

    document.getElementById('railNewFolderBtn').addEventListener('click', createFolder);

    // 폴더 밖(목록의 빈 공간)에 드롭하면 미분류로 뺀다 — 폴더 헤더/본문의 drop 핸들러가
    // stopPropagation()하므로, 여기까지 버블링되는 건 폴더 안이 아닌 곳에 놓은 경우뿐이다.
    var railListEl = document.getElementById('railList');
    railListEl.addEventListener('dragover', function (e) {
      if (isAdminAllMode()) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    railListEl.addEventListener('drop', function (e) {
      if (isAdminAllMode()) return;
      e.preventDefault();
      var pid = e.dataTransfer.getData('text/plain');
      if (pid) moveProjectToFolder(pid, null);
    });

    document.getElementById('railUploadBtn').addEventListener('click', openUploadModal);
    document.getElementById('emptyUploadBtn').addEventListener('click', openUploadModal);
    document.getElementById('uploadModalClose').addEventListener('click', closeUploadModal);
    document.getElementById('btnSourceFromDb').addEventListener('click', openSourceDbModal);
    document.getElementById('signalModalClose').addEventListener('click', closeSignalModal);
    document.getElementById('signalModal').addEventListener('click', function (e) { if (e.target.id === 'signalModal') closeSignalModal(); });
    document.getElementById('btnSigWord').addEventListener('click', function () { runSignalAnalysis(document.getElementById('sigWordInput').value); });
    document.getElementById('sigWordInput').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) runSignalAnalysis(e.target.value); });
    document.getElementById('btnSigGroup').addEventListener('click', runGroupAnalysis);
    document.getElementById('btnSourceSuggest').addEventListener('click', function () {
      var cs = currentMeta && currentMeta.crawl_source;
      if (cs) attachSourceFromDb(cs.uid, rawNameForToken(cs.name), cs.db_name);
    });
    document.getElementById('sourceDbModalClose').addEventListener('click', closeSourceDbModal);
    document.getElementById('sourceDbModal').addEventListener('click', function (e) { if (e.target.id === 'sourceDbModal') closeSourceDbModal(); });
    document.getElementById('btnSrcBack').addEventListener('click', function () {
      document.getElementById('srcFileStep').hidden = true;
      document.getElementById('srcDbStep').hidden = false;
      document.getElementById('srcDbStatus').textContent = '';
    });
    var srcSearchTimer = null;
    document.getElementById('srcDbSearch').addEventListener('input', function (e) {
      clearTimeout(srcSearchTimer);
      var q = e.target.value.trim();
      srcSearchTimer = setTimeout(function () { srcLoadList(q, 1); }, 300);
    });
    document.getElementById('uploadModal').addEventListener('click', function (e) { if (e.target.id === 'uploadModal') closeUploadModal(); });
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (document.getElementById('graphExportDialog').open || document.getElementById('graphSaveDialog').open) return;
      if (!moveFolderMenu.hidden) closeMoveFolderMenu();
      else if (!ctxMenu.hidden) closeRailCtxMenu();
      else if (!document.getElementById('articleModal').hidden) document.getElementById('articleModal').hidden = true;
      else if (!document.getElementById('propsModal').hidden) document.getElementById('propsModal').hidden = true;
      else if (!document.getElementById('signalModal').hidden) closeSignalModal();
      else if (!document.getElementById('sourceDbModal').hidden) closeSourceDbModal();
      else if (!document.getElementById('uploadModal').hidden) closeUploadModal();
      else closeMobileDrawers();
    });

    var fileInput = document.getElementById('modalFileInput');
    var dropzone = document.getElementById('modalDropzone');
    fileInput.addEventListener('change', function () { uploadToRail(fileInput.files[0]); fileInput.value = ''; });
    ['dragenter', 'dragover'].forEach(function (evt) { dropzone.addEventListener(evt, function (e) { e.preventDefault(); dropzone.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (evt) { dropzone.addEventListener(evt, function (e) { e.preventDefault(); dropzone.classList.remove('drag'); }); });
    dropzone.addEventListener('drop', function (e) { uploadToRail(e.dataTransfer.files && e.dataTransfer.files[0]); });
    document.getElementById('btnConfirmZip').addEventListener('click', confirmZipProject);

    document.getElementById('tabBtnZip').addEventListener('click', function () { switchModalTab('zip'); });
    document.getElementById('tabBtnAnalyze').addEventListener('click', function () { switchModalTab('analyze'); });
    document.getElementById('tabBtnCrawl').addEventListener('click', function () { switchModalTab('crawl'); });

    document.getElementById('crawlDbSearch').addEventListener('input', function () {
      var q = this.value;
      clearTimeout(crawlDbSearchTimer);
      crawlDbSearchTimer = setTimeout(function () { loadCrawlDbList(q); }, 300);
    });
    document.getElementById('btnCrawlBack').addEventListener('click', function () {
      document.getElementById('crawlFileStep').hidden = true;
      document.getElementById('crawlDbStep').hidden = false;
      document.getElementById('crawlAnalyzeForm').hidden = true;
      document.getElementById('crawlStatus').textContent = '';
    });
    document.getElementById('btnCrawlStartAnalyze').addEventListener('click', startCrawlAnalyze);
    document.getElementById('crawlOptSplit').addEventListener('change', function () {
      document.getElementById('crawlSplitCustomField').hidden = this.value.indexOf('직접') !== 0;
    });

    var analyzeInput = document.getElementById('analyzeFileInput');
    var analyzeDropzone = document.getElementById('analyzeDropzone');
    analyzeInput.addEventListener('change', function () { onAnalyzeFileSelected(analyzeInput.files[0]); analyzeInput.value = ''; });
    ['dragenter', 'dragover'].forEach(function (evt) { analyzeDropzone.addEventListener(evt, function (e) { e.preventDefault(); analyzeDropzone.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (evt) { analyzeDropzone.addEventListener(evt, function (e) { e.preventDefault(); analyzeDropzone.classList.remove('drag'); }); });
    analyzeDropzone.addEventListener('drop', function (e) { onAnalyzeFileSelected(e.dataTransfer.files && e.dataTransfer.files[0]); });
    document.getElementById('btnStartAnalyze').addEventListener('click', startAnalyze);
    document.getElementById('optSplit').addEventListener('change', function () {
      document.getElementById('splitCustomField').hidden = this.value.indexOf('직접') !== 0;
    });

    document.getElementById('railLogout').addEventListener('click', function () {
      // 로그인은 knpu.re.kr 중앙 로그인이 전담하므로, 로그아웃도 그쪽 세션(쿠키)을 지운다
      fetch(KNPU.logoutUrl(), { method: 'POST', credentials: 'include' })
        .then(function () { location.href = KNPU.loginUrl(); });
    });

    // 화면 다크모드는 더 이상 이 앱만의 버튼이 아니라 상단 그라디언트 바의 테마
    // 설정(모든 KNPU 사이트 공용)에서 켜고 끈다. shared_ui/theme.js가 이 이벤트를
    // 쏘면 다크 팔레트를 쓰는 플롯/범례를 다시 그려준다.
    window.addEventListener('knpu-ui-theme-mode-change', function () {
      renderRail();
      onPlotResize();
      renderGroupLegend();
    });

    // ---- 산점도 탭 / 확대·축소 ----
    document.getElementById('tabKem').addEventListener('click', function () { switchPlotTab('dov'); });
    document.getElementById('tabKim').addEventListener('click', function () { switchPlotTab('dod'); });
    document.getElementById('btnZoomIn').addEventListener('click', function () { zoomBy(1.3); });
    document.getElementById('btnZoomOut').addEventListener('click', function () { zoomBy(1 / 1.3); });
    document.getElementById('btnZoomReset').addEventListener('click', function () { resetZoomState(); applyTransform(); applyVisibility(); });
    bindPlotEvents();

    // ---- 검색 ----
    document.getElementById('search').addEventListener('input', function (e) {
      searchQuery = e.target.value.trim().toLowerCase();
      renderWordList();
      applyVisibility();
    });

    // ---- 사분면(그룹) 표시 토글 ----
    document.getElementById('groupLegend').addEventListener('change', function (e) {
      var g = e.target.getAttribute && e.target.getAttribute('data-group');
      if (!g) return;
      groupVisible[g] = e.target.checked;
      applyVisibility();
    });
    document.getElementById('groupAll').addEventListener('click', function () {
      SIGNAL_KEYS.forEach(function (k) { groupVisible[k] = true; });
      renderGroupLegend(); applyVisibility();
    });
    document.getElementById('groupNone').addEventListener('click', function () {
      SIGNAL_KEYS.forEach(function (k) { groupVisible[k] = false; });
      renderGroupLegend(); applyVisibility();
    });

    // ---- 단어 끄기 ----
    document.getElementById('wlSearch').addEventListener('input', function (e) {
      searchQuery = e.target.value.trim().toLowerCase();
      document.getElementById('search').value = e.target.value;
      renderWordList();
      applyVisibility();
    });
    document.getElementById('wlBox').addEventListener('change', function (e) {
      var t = e.target;
      if (t && t.matches('input[data-word]')) setWordHidden(t.getAttribute('data-word'), t.checked);
    });
    document.getElementById('wlAll').addEventListener('click', function () {
      currentListedWords().forEach(function (w) { hiddenWords[w] = true; });
      renderWordList(); applyVisibility();
    });
    document.getElementById('wlNone').addEventListener('click', function () {
      currentListedWords().forEach(function (w) { delete hiddenWords[w]; });
      renderWordList(); applyVisibility();
    });
    document.getElementById('wlInvert').addEventListener('click', function () {
      currentListedWords().forEach(function (w) { if (hiddenWords[w]) delete hiddenWords[w]; else hiddenWords[w] = true; });
      renderWordList(); applyVisibility();
    });

    // ---- 해석 ----
    document.getElementById('interpKwSearch').addEventListener('input', function (e) {
      interpKwSearchQuery = e.target.value.trim().toLowerCase();
      renderInterpretKeywordPicker();
    });
    document.getElementById('interpKwChips').addEventListener('change', function (e) {
      var t = e.target;
      if (t && t.matches('input[data-kw]')) setInterpretKeyword(t.getAttribute('data-kw'), t.checked);
    });
    document.getElementById('btnInterpret').addEventListener('click', doInterpret);
    document.getElementById('articleModalClose').addEventListener('click', function () { document.getElementById('articleModal').hidden = true; });
    document.getElementById('articleModal').addEventListener('click', function (e) { if (e.target.id === 'articleModal') document.getElementById('articleModal').hidden = true; });
    var sourceInput = document.getElementById('sourceFileInput');
    var sourceDropzone = document.getElementById('sourceDropzone');
    sourceInput.addEventListener('change', function () { uploadSource(sourceInput.files[0]); sourceInput.value = ''; });
    ['dragenter', 'dragover'].forEach(function (evt) { sourceDropzone.addEventListener(evt, function (e) { e.preventDefault(); sourceDropzone.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (evt) { sourceDropzone.addEventListener(evt, function (e) { e.preventDefault(); sourceDropzone.classList.remove('drag'); }); });
    sourceDropzone.addEventListener('drop', function (e) { uploadSource(e.dataTransfer.files && e.dataTransfer.files[0]); });

    // ---- 내보내기 ----
    document.getElementById('btnExportPng').addEventListener('click', exportPlotPng);
    document.getElementById('btnGraphAdjust').addEventListener('click', exportPlotPng);
    document.getElementById('showAllLabels').addEventListener('change', applyVisibility);
    document.getElementById('btnDownloadRaw').addEventListener('click', function () {
      if (!projectId) return;
      window.open('/api/projects/' + projectId + '/download', '_blank');
    });

    window.addEventListener('popstate', function () {
      var id = parseProjectId();
      if (id === projectId) return;
      projectId = id;
      if (id) {
        document.getElementById('emptyProject').hidden = true;
        loadProject(id);
      } else {
        graph = null;
        document.getElementById('emptyProject').hidden = false;
        document.getElementById('projectName').textContent = 'KEMKIM Analyzer';
        document.getElementById('plot').innerHTML = '';
        renderAnalysisOptions(null);
      }
      highlightActiveRailItem();
    });
  }

  // ---------------------------------------------------------------
  // 초기화
  // ---------------------------------------------------------------
  bindEvents();
  initJobs();
  var initialProjects = loadRailProjects();
  loadMe().then(function () {
    if (isAdminAllMode()) initialProjects.then(loadRailProjects);
  });
  if (projectId) {
    loadProject(projectId);
  } else {
    var lastId = localStorage.getItem(LAST_PROJECT_KEY);
    if (lastId) {
      switchProject(lastId, true);
    } else {
      initialProjects.then(function () {
        document.getElementById('loading').classList.add('hide');
        document.getElementById('emptyProject').hidden = false;
      });
    }
  }
})();
