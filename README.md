# JoinQuant Auto

自动登录 [JoinQuant（聚宽）](https://www.joinquant.com)，完成签到并领取每日积分。支持拼图验证码自动识别与破解。

## 功能

- 自动探测/启动 Chrome 调试端口
- 自动登录（已登录则跳过）
- 每日签到
- 领取积分任务：策略被克隆、研究被克隆、文章被点赞、浏览社区文章
- 自动识别并破解拼图验证码

## 依赖

- Node.js + npm
- Python 3
- Chrome 浏览器
- Python 包：`Pillow`、`numpy`、`scipy`

## 安装

```bash
npm install
pip3 install Pillow numpy scipy
```

## 配置

编辑 `scripts/claim.js`，填入账号密码：

```javascript
const USERNAME = process.env.JOINQUANT_USERNAME || '你的手机号';
const PASSWORD = process.env.JOINQUANT_PASSWORD || '你的密码';
```

或设置环境变量：

```bash
export JOINQUANT_USERNAME="你的手机号"
export JOINQUANT_PASSWORD="你的密码"
```

## 运行

```bash
node scripts/claim.js
```

执行流程：

1. 探测 Chrome 调试端口（9223~9226, 19222），未启动则自动启动
2. 新开标签页打开积分中心
3. 未登录则自动登录
4. 签到（如遇验证码自动破解）
5. 领取所有可领积分
6. 输出可用积分与总积分

## 文件结构

```
.
├── captcha_solver.py    # 拼图验证码求解器
├── package.json         # Node 依赖
├── scripts/
│   └── claim.js         # 主脚本
└── README.md
```

## 注意事项

- Chrome 使用独立的 `chrome_debug_profile`，不影响日常浏览器
- 脚本执行完成后保留标签页，不关闭浏览器
- 浏览社区文章任务需真实停留阅读，系统会检测行为
