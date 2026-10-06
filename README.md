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

## 安装（跨平台）

```bash
npm install
pip3 install Pillow numpy scipy
```

Windows 若无 `pip3`，用 `py -m pip install Pillow numpy scipy`。

## 配置

脚本从环境变量读取账号密码（也可修改 `scripts/claim.js` 中的默认值）。

**Mac / Linux（export）**

```bash
export JOINQUANT_USERNAME="你的手机号"
export JOINQUANT_PASSWORD="你的密码"
```

**Windows（cmd 的 set）**

```bat
set JOINQUANT_USERNAME=你的手机号
set JOINQUANT_PASSWORD=你的密码
```

可选环境变量：

| 变量 | 作用 | 说明 |
|---|---|---|
| `JOINQUANT_CHROME_PROFILE` | Chrome 调试 profile 路径 | 默认 `%USERPROFILE%\chrome_debug_profile`（Mac/Linux 为 `~/chrome_debug_profile`） |
| `CHROME_PATH` | 指定 Chrome 可执行文件 | 自动探测常见的 Win/Mac/Linux 安装路径，找不到时才需手动设置 |
| `PYTHON_PATH` | 指定 Python 可执行文件 | 自动探测 `py`/`python`/`python3`，找不到时才需手动设置 |
| `JOINQUANT_LOGIN_CHECK` | 登录态检测用的用户名 | 默认取 `JOINQUANT_USERNAME` |

## 运行

```bash
node scripts/claim.js
```

执行流程：

1. 探测 Chrome 调试端口（9223~9226, 19222），未启动则自动启动
2. 新开标签页打开积分中心
3. 未登录则自动登录（如遇验证码自动破解）
4. 签到
5. 领取所有可领积分（发文章类任务会被跳过）
6. 输出可用积分与总积分

脚本会自动关闭它启动的 Chrome；若复用了你已存在的浏览器，则保留不关闭。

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
- 脚本会自动关闭它启动的 Chrome；复用了已有浏览器时不关闭
- 浏览社区文章任务需真实停留阅读，系统会检测行为
