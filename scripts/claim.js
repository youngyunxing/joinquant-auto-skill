#!/usr/bin/env node
const CDP = require('chrome-remote-interface');
const fs = require('fs');
const { execSync, spawn } = require('child_process');
const os = require('os');
const path = require('path');

const CAPTCHA_SOLVER = path.join(__dirname, '..', 'captcha_solver.py');
// 跨平台临时文件（Windows 走 %TEMP%，Linux/Mac 走 /tmp；captcha_solver.py 同目录）
const TMP_RESP_FILE = path.join(os.tmpdir(), 'captcha_response.json');
const TMP_HQ_IMG = path.join(os.tmpdir(), 'hq_img.png');
const CANDIDATE_PORTS = [9223, 9224, 9225, 9226, 19222];
let CDP_PORT = null;
const PYTHON = findPython();
const USERNAME = process.env.JOINQUANT_USERNAME || '';
const PASSWORD = process.env.JOINQUANT_PASSWORD || '';
// 跨平台：独立调试 profile 放系统用户目录，Windows 走 %LOCALAPPDATA%
const CHROME_PROFILE = process.env.JOINQUANT_CHROME_PROFILE || path.join(os.homedir(), 'chrome_debug_profile');

// 找 Chrome 可执行文件（Windows 常见安装路径 + 环境变量覆盖）
function findChrome() {
  const platform = process.platform;
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  } else if (platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

// 找 Python（Windows 常见是 py/python，Mac/Linux 是 python3）
function findPython() {
  const candidates = process.env.PYTHON_PATH
    ? [process.env.PYTHON_PATH]
    : (process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python']);
  for (const c of candidates) {
    try {
      execSync(`${c} --version`, { stdio: 'ignore' });
      return c;
    } catch (e) { /* 下一个 */ }
  }
  return null;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// 探测可用的 Chrome 调试端口
async function findWorkingPort() {
  for (const port of CANDIDATE_PORTS) {
    try {
      await CDP.List({ port });
      console.log(`[Chrome] Found working debug port: ${port}`);
      return port;
    } catch (e) {
      // 端口不可用，继续探测下一个
    }
  }
  return null;
}

// 检查 Chrome 是否已启动调试端口
async function isChromeRunning(port) {
  try {
    await CDP.List({ port });
    return true;
  } catch (e) {
    return false;
  }
}

// 自动启动 Chrome
function startChrome(port) {
  const chromePath = findChrome();
  if (!chromePath) {
    throw new Error('Chrome not found. Set CHROME_PATH env to your chrome executable.');
  }
  console.log(`[Chrome] Starting ${chromePath} with debug port ${port}...`);
  const args = [
    `--user-data-dir=${CHROME_PROFILE}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=AutofillServerCommunication,PasswordManager',
    '--disable-single-click-autofill',
    '--disable-autofill-keyboard-accessory-view',
  ];
  // spawn 分离启动：Windows 用 detached+stdio ignore，Mac/Linux 加 & 语义（unref）
  const child = spawn(chromePath, args, { stdio: 'ignore', detached: true });
  child.unref();
}

// 等待 Chrome 调试端口就绪
async function waitForChrome(maxRetries = 30) {
  for (let i = 0; i < maxRetries; i++) {
    if (await isChromeRunning(CDP_PORT)) {
      console.log('[Chrome] Debug port ready');
      return true;
    }
    console.log(`[Chrome] Waiting for debug port... (${i + 1}/${maxRetries})`);
    await sleep(1000);
  }
  throw new Error('Chrome debug port not available after ' + maxRetries + ' seconds');
}

async function getOrCreateTab() {
  // 总是新建标签页，不关闭原有浏览器
  const tab = await CDP.New({ url: 'https://www.joinquant.com/view/user/floor?type=creditsdesc', port: CDP_PORT });
  return { wsUrl: tab.webSocketDebuggerUrl, id: tab.id };
}

async function solveCaptcha(client, retries = 3) {
  const { Runtime } = client;
  for (let attempt = 0; attempt < retries; attempt++) {
    console.log(`[Captcha] Solving (attempt ${attempt + 1}/${retries})...`);

    const captcharRes = await Runtime.evaluate({
      expression: `
        fetch('https://www.joinquant.com/common/verifyCode/captchar', {
          method: 'POST',
          headers: {'X-Requested-With': 'XMLHttpRequest'}
        }).then(r => r.text())
      `,
      awaitPromise: true,
      returnByValue: true
    });
    fs.writeFileSync(TMP_RESP_FILE, captcharRes.result.value);

    const hqImgRes = await Runtime.evaluate({
      expression: `
        (async () => {
          const el = document.querySelector('#xy_img');
          if (!el) return {error: 'no xy_img'};
          const style = window.getComputedStyle(el);
          const imgUrl = style.backgroundImage.slice(4, -1).replace(/["']/g, '');
          return {base64: imgUrl.split(',')[1]};
        })()
      `,
      awaitPromise: true,
      returnByValue: true
    });
    if (hqImgRes.result.value?.error) {
      console.log('[Captcha] No captcha image, waiting...');
      await sleep(2000);
      continue;
    }
    fs.writeFileSync(TMP_HQ_IMG, Buffer.from(hqImgRes.result.value.base64, 'base64'));

    // 以命令行参数把两个临时文件路径传给 solver，避免 Node/Python tempdir 解析不一致
    if (!PYTHON) throw new Error('Python not found. Set PYTHON_PATH env or install Python.');
    const solverOut = execSync(`${PYTHON} "${CAPTCHA_SOLVER}" "${TMP_RESP_FILE}" "${TMP_HQ_IMG}"`, { encoding: 'utf8' });
    const match = solverOut.match(/GAP_X=(\d+)/);
    if (!match) {
      console.log('[Captcha] Failed to parse GAP_X, retrying...');
      await sleep(1000);
      continue;
    }
    const gapX = parseInt(match[1]);
    console.log('[Captcha] GAP_X =', gapX);

    const validateRes = await Runtime.evaluate({
      expression: `
        fetch('https://www.joinquant.com/common/verifyCode/validate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: 'axisX=${gapX}'
        }).then(r => r.json())
      `,
      awaitPromise: true,
      returnByValue: true
    });
    const validateData = validateRes.result.value;
    console.log('[Captcha] Validate:', JSON.stringify(validateData).substring(0, 150));

    if (validateData?.data?.result) {
      const token = validateData.data.token;
      const injectRes = await Runtime.evaluate({
        expression: `
          (() => {
            const token = '${token}';
            const btn = Array.from(document.querySelectorAll('button')).find(
              b => ['签到','立即领取'].includes(b.textContent.trim())
            );
            if (!btn) return {error: 'target button not found'};
            let comp = btn.__vue__ || btn.__vue;
            if (!comp) return {error: 'no vue instance'};
            for (let i = 0; i < 5; i++) {
              if (comp.getToken && typeof comp.getToken === 'function') {
                comp.getToken(token);
                return {injected: true, level: i};
              }
              if (!comp.$parent) break;
              comp = comp.$parent;
            }
            return {error: 'getToken not found'};
          })()
        `,
        returnByValue: true
      });
      console.log('[Captcha] Inject:', injectRes.result.value);
      await sleep(2000);
      return true;
    }

    console.log('[Captcha] Validate failed, retrying...');
    await sleep(2000 + attempt * 1000);
  }
  return false;
}

// 获取所有任务卡片信息
async function getTaskCards(Runtime) {
  const res = await Runtime.evaluate({
    expression: `
      (() => {
        const cards = [...document.querySelectorAll('.el-card')];
        const results = [];
        for (const card of cards) {
          const btns = [...card.querySelectorAll('button span')].map(s => s.textContent.trim());
          if (btns.length === 0) continue;
          const firstLine = card.textContent.trim().split('\\n')[0]?.trim() || '';
          results.push({title: firstLine.substring(0, 40), buttons: btns});
        }
        return results;
      })()
    `,
    returnByValue: true
  });
  return res.result.value || [];
}

// 在指定任务卡片内点击按钮
async function clickButtonInCard(Runtime, taskKeyword, buttonKeyword) {
  const res = await Runtime.evaluate({
    expression: `
      (() => {
        const cards = [...document.querySelectorAll('.el-card, .jq-c-task-item, [class*="card"]')];
        let targetCard = null;
        for (const card of cards) {
          if (card.textContent.includes('${taskKeyword}')) {
            targetCard = card;
            break;
          }
        }
        if (!targetCard) return {found: false, reason: 'card not found'};
        const spans = [...targetCard.querySelectorAll('button span')];
        const span = spans.find(s => s.textContent.trim().includes('${buttonKeyword}'));
        if (!span) return {found: false, reason: 'button not found', cardButtons: spans.map(s => s.textContent.trim())};
        span.parentElement.click();
        return {found: true, clicked: true, text: span.textContent.trim()};
      })()
    `,
    returnByValue: true
  });
  return res.result.value;
}

// 浏览社区文章
async function browseArticle(client, Runtime, Page) {
  console.log('[Task] Browsing community article...');

  // 获取"浏览社区文章"卡片的按钮链接
  const linkRes = await Runtime.evaluate({
    expression: `
      (() => {
        const cards = [...document.querySelectorAll('.el-card, .jq-c-task-item, [class*="card"]')];
        let targetCard = null;
        for (const card of cards) {
          if (card.textContent.includes('浏览社区文章')) {
            targetCard = card;
            break;
          }
        }
        if (!targetCard) return {found: false};
        const spans = [...targetCard.querySelectorAll('button span')];
        const span = spans.find(s => s.textContent.trim().includes('去看看'));
        if (!span) return {found: false};
        const a = span.closest('a');
        if (a && a.href) return {found: true, href: a.href};
        return {found: true, href: 'https://www.joinquant.com/view/community/list?listType=1'};
      })()
    `,
    returnByValue: true
  });

  const linkUrl = linkRes.result.value?.href || '';
  console.log('[Task] Article link:', linkUrl);

  // 如果链接直接是文章页，直接浏览
  if (linkUrl.includes('detail') || linkUrl.includes('post')) {
    await Page.navigate({ url: linkUrl });
    await sleep(5000);
  } else {
    // 导航到社区列表
    await Page.navigate({ url: linkUrl || 'https://www.joinquant.com/view/community/list?listType=1' });
    await sleep(5000);

    // 滚动加载
    await Runtime.evaluate({ expression: `window.scrollTo(0, document.body.scrollHeight);`, returnByValue: true });
    await sleep(3000);
    await Runtime.evaluate({ expression: `window.scrollTo(0, document.body.scrollHeight);`, returnByValue: true });
    await sleep(3000);

    // 从Vue组件提取postId，导航到中间文章
    const articles = await Runtime.evaluate({
      expression: `
        (() => {
          const items = [...document.querySelectorAll('.jq-c-list_community__item')];
          return items.map((item, i) => {
            let el = item;
            let postId = null;
            let title = '';
            for (let d = 0; d < 5; d++) {
              const vue = el.__vue__ || el.__vue;
              if (vue && vue.postId) {
                postId = vue.postId;
                title = vue.title || '';
                break;
              }
              el = el.parentElement;
              if (!el) break;
            }
            if (!title) {
              const textEl = item.querySelector('.jq-c-list_community__text');
              title = textEl?.textContent?.trim() || '';
            }
            return {index: i, postId, title: title.substring(0, 80)};
          }).filter(a => a.postId && a.title.length > 3);
        })()
      `,
      returnByValue: true
    });
    const articleList = articles.result.value || [];
    if (articleList.length > 0) {
      const midIndex = Math.floor(articleList.length / 2);
      const target = articleList[midIndex];
      const articleUrl = `https://www.joinquant.com/view/community/detail/${target.postId}`;
      console.log('[Task] Navigating to article:', target.title);
      await Page.navigate({ url: articleUrl });
      await sleep(5000);
    }
  }

  // 停留浏览
  console.log('[Task] Reading article for 35s...');
  await Runtime.evaluate({
    expression: `
      window.scrollTo(0, 400);
      setTimeout(() => window.scrollTo(0, 800), 10000);
      setTimeout(() => window.scrollTo(0, 1200), 20000);
      setTimeout(() => window.scrollTo(0, 1600), 30000);
    `,
    returnByValue: true
  });
  await sleep(35000);

  // 返回积分中心
  await Page.navigate({ url: 'https://www.joinquant.com/view/user/floor?type=creditsdesc' });
  await sleep(5000);
}

async function run() {
  // ponytail: 记录是否为脚本启动的 Chrome；仅这种才在结束时关闭，避免误关用户已有浏览器
  let startedByScript = false;

  // 探测可用的 Chrome 调试端口
  CDP_PORT = await findWorkingPort();

  if (!CDP_PORT) {
    console.log('[Chrome] No working port found, starting Chrome...');
    CDP_PORT = CANDIDATE_PORTS[0];
    startChrome(CDP_PORT);
    startedByScript = true;
    await waitForChrome();
  }

  const { wsUrl: target, id: tabId } = await getOrCreateTab();
  console.log('[CDP] Connected to', target);
  let client = await CDP({ target });
  let { Runtime, Page } = client;
  await Page.enable();
  await Runtime.enable();

  // Navigate to credits page
  await Page.navigate({ url: 'https://www.joinquant.com/view/user/floor?type=creditsdesc' });
  await sleep(4000);

  // Check login state
  const pageText = await Runtime.evaluate({
    expression: `document.body.innerText`,
    returnByValue: true
  });
  // 校验登录态：检查页面上出现的登录用户名（可配置，默认读环境变量 JOINQUANT_LOGIN_CHECK）
  const loginCheckName = process.env.JOINQUANT_LOGIN_CHECK || USERNAME;
  const isLoggedIn = loginCheckName && pageText.result.value.includes(loginCheckName);

  if (!isLoggedIn) {
    console.log('[Login] Not logged in, performing login...');
    // Close current tab and create fresh login tab
    await CDP.Close({ id: tabId, port: CDP_PORT });
    const loginTab = await CDP.New({ url: 'https://www.joinquant.com/user/login/index', port: CDP_PORT });
    const loginClient = await CDP({ target: loginTab.webSocketDebuggerUrl });
    const { Runtime: LR, Page: LP } = loginClient;
    await LP.enable();
    await LR.enable();
    await sleep(8000);

    // Fill form with execCommand then immediately submit (beat autofill)
    const loginRes = await LR.evaluate({
      expression: `
        (() => {
          const u = document.querySelector('input[name="username"]');
          const p = document.querySelector('input[name="pwd"]');
          const cb = document.querySelector('#agreementBox');
          const btn = document.querySelector('button.btnPwdSubmit');
          if (!u || !p || !btn) return {ok: false, reason: 'missing elements'};

          // Focus and execCommand insert (triggers input events like real typing)
          u.focus();
          u.select();
          document.execCommand('insertText', false, '${USERNAME}');
          u.dispatchEvent(new Event('input', {bubbles: true}));
          u.dispatchEvent(new Event('change', {bubbles: true}));

          p.focus();
          p.select();
          document.execCommand('insertText', false, '${PASSWORD}');
          p.dispatchEvent(new Event('input', {bubbles: true}));
          p.dispatchEvent(new Event('change', {bubbles: true}));

          if (cb) { cb.checked = true; cb.dispatchEvent(new Event('change', {bubbles: true})); }

          const uVal = u.value;
          const pVal = p.value ? p.value.substring(0,3) : '';
          return {ok: true, u: uVal, p: pVal};
        })()
      `,
      returnByValue: true
    });
    console.log('[Login] Fill result:', loginRes.result.value);

    // Immediately click login before autofill can override
    if (loginRes.result.value?.ok) {
      await LR.evaluate({ expression: `document.querySelector('button.btnPwdSubmit').click()`, returnByValue: true });
    }
    await sleep(3000);

    const hasCaptcha = await LR.evaluate({
      expression: `!!document.querySelector('#yth_captchar #xy_img')`,
      returnByValue: true
    });
    if (hasCaptcha.result.value) {
      await solveCaptcha(loginClient);
    }

    for (let i = 0; i < 15; i++) {
      const url = await LR.evaluate({ expression: 'location.href', returnByValue: true });
      if (!url.result.value.includes('login')) break;
      await sleep(1000);
    }

    await loginClient.close();

    // Create fresh credits tab
    const creditsTab = await CDP.New({ url: 'https://www.joinquant.com/view/user/floor?type=creditsdesc', port: CDP_PORT });
    const creditsClient = await CDP({ target: creditsTab.webSocketDebuggerUrl });
    const { Runtime: CR, Page: CP } = creditsClient;
    await CP.enable();
    await CR.enable();
    await sleep(6000);

    // Reassign client for the rest of the script
    client = creditsClient;
    Runtime = CR;
    Page = CP;
  }

  // ==================== Phase 1: 签到 ====================
  console.log('\n[Phase 1] Sign-in...');
  const signInBtn = await Runtime.evaluate({
    expression: `
      (() => {
        const span = [...document.querySelectorAll('button span')].find(s => s.textContent.trim() === '签到');
        return {found: !!span};
      })()
    `,
    returnByValue: true
  });

  if (signInBtn.result.value?.found) {
    await Runtime.evaluate({
      expression: `
        (() => {
          const span = [...document.querySelectorAll('button span')].find(s => s.textContent.trim() === '签到');
          if (span) span.parentElement.click();
        })()
      `,
      returnByValue: true
    });
    await sleep(2000);
    const hasCaptcha = await Runtime.evaluate({
      expression: `!!document.querySelector('#yth_captchar #xy_img')`,
      returnByValue: true
    });
    if (hasCaptcha.result.value) await solveCaptcha(client);
    console.log('[Phase 1] Sign-in clicked');
  } else {
    console.log('[Phase 1] Already signed in or no sign-in button');
  }

  // Reload to get fresh state
  await Page.reload();
  await sleep(6000);

  // ==================== Phase 2: 打印当前任务状态 ====================
  console.log('\n[Phase 2] Current task status:');
  const cards = await getTaskCards(Runtime);
  if (cards.length === 0) {
    console.log('  (No task cards detected, retrying after 3s...)');
    await sleep(3000);
    const cardsRetry = await getTaskCards(Runtime);
    for (const card of cardsRetry) {
      console.log(`  - ${card.title}: [${card.buttons.join(', ')}]`);
    }
  } else {
    for (const card of cards) {
      console.log(`  - ${card.title}: [${card.buttons.join(', ')}]`);
    }
  }

  // ==================== Phase 3: 领取所有"立即领取" ====================
  console.log('\n[Phase 3] Claiming all "立即领取" points...');
  const claimTasks = [
    // ponytail: 策略/研究被克隆、文章被点赞、回答被采纳 需先去平台发文章/回答才可领，跳过
    { keyword: '浏览社区文章', name: 'Browse Article' },
  ];

  for (const task of claimTasks) {
    const result = await clickButtonInCard(Runtime, task.keyword, '立即领取');
    if (result?.found) {
      console.log(`  [Claimed] ${task.name}: ${result.text}`);
      await sleep(2000);
      // 检查是否有验证码
      const hasCaptcha = await Runtime.evaluate({
        expression: `!!document.querySelector('#yth_captchar #xy_img')`,
        returnByValue: true
      });
      if (hasCaptcha.result.value) {
        await solveCaptcha(client);
        await Page.reload();
        await sleep(3000);
      }
    } else if (result?.reason === 'button not found') {
      console.log(`  [Skip] ${task.name}: no "立即领取" button`);
    } else if (result?.reason === 'card not found') {
      console.log(`  [Skip] ${task.name}: task card not found`);
    }
  }

  // ==================== Phase 4: 处理"去看看"/"再去看看"（仅浏览社区文章）====================
  console.log('\n[Phase 4] Checking "去看看" tasks...');
  const browseCard = cards.find(c => c.title.includes('浏览社区文章'));
  if (browseCard && browseCard.buttons.some(b => b.includes('去看看'))) {
    console.log('[Phase 4] Browse article task has "去看看", starting browse...');
    await browseArticle(client, Runtime, Page);

    // 浏览回来后先刷新页面确保状态最新
    console.log('[Phase 4] Reloading page after browse...');
    await Page.reload();
    await sleep(6000);

    // 浏览回来后再次尝试领取
    console.log('[Phase 4] Trying to claim after browse...');
    const claimResult = await clickButtonInCard(Runtime, '浏览社区文章', '立即领取');
    if (claimResult?.found) {
      console.log('[Phase 4] Browse points claim clicked, checking captcha...');
      await sleep(2000);
      // 检查是否触发验证码（与Phase 3保持一致）
      const hasCaptcha = await Runtime.evaluate({
        expression: `!!document.querySelector('#yth_captchar #xy_img')`,
        returnByValue: true
      });
      if (hasCaptcha.result.value) {
        console.log('[Phase 4] Captcha detected, solving...');
        await solveCaptcha(client);
        await Page.reload();
        await sleep(4000);
      }
      console.log('[Phase 4] Browse points claimed!');
    } else if (claimResult?.reason === 'button not found') {
      console.log('[Phase 4] No "立即领取" button after browse, task may need more time');
    }
  } else {
    console.log('[Phase 4] No "去看看" in browse article task');
  }

  // ==================== Phase 4.5: 再次检查"立即领取"（处理延迟）====================
  console.log('\n[Phase 4.5] Rechecking "立即领取" after browse...');
  await Page.reload();
  await sleep(6000);
  const recheckResult = await clickButtonInCard(Runtime, '浏览社区文章', '立即领取');
  if (recheckResult?.found) {
    console.log('[Phase 4.5] Found delayed claim button, clicking...');
    await sleep(2000);
    const hasCaptcha = await Runtime.evaluate({
      expression: `!!document.querySelector('#yth_captchar #xy_img')`,
      returnByValue: true
    });
    if (hasCaptcha.result.value) {
      await solveCaptcha(client);
      await Page.reload();
      await sleep(4000);
    }
  }

  // ==================== Phase 5: 最终状态 ====================
  console.log('\n[Phase 5] Final status:');
  await Page.reload();
  await sleep(6000);

  const finalCards = await getTaskCards(Runtime);
  if (finalCards.length === 0) {
    console.log('  (No task cards detected, retrying after 3s...)');
    await sleep(3000);
    const finalCardsRetry = await getTaskCards(Runtime);
    for (const card of finalCardsRetry) {
      console.log(`  - ${card.title}: [${card.buttons.join(', ')}]`);
    }
  } else {
    for (const card of finalCards) {
      console.log(`  - ${card.title}: [${card.buttons.join(', ')}]`);
    }
  }

  const available = await Runtime.evaluate({
    expression: `
      [...document.querySelectorAll('span')].find(s => s.previousSibling?.textContent?.includes('可用积分'))?.textContent?.trim() || ''
    `,
    returnByValue: true
  });
  const total = await Runtime.evaluate({
    expression: `document.querySelector('h4 + p span')?.textContent?.trim() || ''`,
    returnByValue: true
  });
  console.log(`\n  Available: ${available.result.value}`);
  console.log(`  Total: ${total.result.value}`);

  if (startedByScript) {
    console.log('[Cleanup] Closing Chrome (started by script)...');
    try { await client.Browser.close(); } catch (e) { console.log('[Cleanup] Browser close:', e.message); }
  } else {
    // 复用用户已有浏览器：只断开 CDP，保留浏览器
    console.log('[Cleanup] Done (existing browser preserved)');
    await client.close();
  }
}

run().catch(err => {
  console.error('[Fatal]', err.message);
  process.exit(1);
});
