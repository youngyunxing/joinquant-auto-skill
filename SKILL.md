# JoinQuant 自动领积分

自动登录 JoinQuant（聚宽），签到并领取每日积分（策略被克隆、研究被克隆、文章被点赞、浏览社区文章）。

## 前置依赖

- Node.js + npm
- Python 3 + Pillow + numpy + scipy
- Chrome 浏览器（Mac 推荐）

```bash
# 安装 Node 依赖
npm install

# 安装 Python 依赖
pip3 install Pillow numpy scipy
```

## 配置账号

在 `scripts/claim.js` 中修改账号密码（或设置环境变量）：

```javascript
const USERNAME = process.env.JOINQUANT_USERNAME || '你的手机号';
const PASSWORD = process.env.JOINQUANT_PASSWORD || '你的密码';
```

## 运行

```bash
node scripts/claim.js
```

脚本会自动：
1. 探测 Chrome 调试端口（9223~9226, 19222），未启动则自动启动
2. 新标签页打开积分中心
3. 未登录则自动登录（支持拼图验证码自动识别）
4. 签到
5. 领取所有可领积分（策略被克隆、研究被克隆、文章被点赞、浏览社区文章）
6. 如遇验证码自动调用 `captcha_solver.py` 求解
7. 最终输出可用积分和总积分

## 注意

- Chrome 使用独立的 `chrome_debug_profile`，不影响日常浏览器
- 标签页执行完成后保留，不关闭浏览器
