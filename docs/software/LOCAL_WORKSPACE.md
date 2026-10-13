# 本地工作目录与整理规则

正式工作目录为 `E:\git_Projects\grid-forming-converter-stability`，源码协同使用 `main`。本目录同时包含开发依赖、本地研究资料和生成物，因此本地目录大小不等于 GitHub 源码大小，也不等于交付包大小。

## 文件归属

| 位置 | 用途 | 整理原则 |
| --- | --- | --- |
| `apps/`、`backend/`、`src/`、`tests/`、`scripts/`、`packaging/` | 软件、测试与构建源码 | 保留；修改通过 Git 管理 |
| `docs/`、`notes/`、`experiments/`、`results/` | 说明、开发记录、实验与结果 | 保留来源、失败样本及冻结输入，不以扩展名批量删除 |
| `references/`、`external/` | 论文、官方源码与第三方本地资料 | 保留原始目录结构；公开来源入口为 `references/SOURCES.md` |
| `apps/web/node_modules/` | 当前网页开发依赖 | 本轮保留，避免重复下载；不进入 Git 或运行包 |
| `output/release/` | 运行包、历史 ZIP 和本机使用记录 | 保留历史 ZIP 与最新可用包，清理已校核的重复解压副本 |
| `output/release/local-history/` | 整理前保存的独有文件与历史诊断 | 本地保留；整理脚本按文件哈希核对，不进入 Git |
| `output/*-review/`、`output/presentation-build/` | 页面或材料检查生成物 | 本地保留，不作为当前软件版本或已验证结论的替代物 |
| `tmp/` | 临时运行副本、隔离研究环境及诊断 | 不整目录删除；仅清理明确命名、确认归属的可再生成部分 |

私人记录与第三方原始归档通过窄范围忽略规则保持本地。新增忽略规则不是删除规则，不能据此把未跟踪文件当成无价值文件。

## 安全整理

```powershell
# 默认只列计划
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/clean_local_workspace.ps1

# 经核对后执行白名单内整理
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/clean_local_workspace.ps1 -Apply
```

该工具只处理明确列出的旧运行副本和构建副本，不扫描或删除本机其他项目。旧运行副本须逐文件与保留的 ZIP 比较；额外或改变过的文件须先归档并核对。任何越界路径、链接、受 Git 跟踪的文件或无法确认的文件都会阻止相应清理。源码、论文、研究结果、开发依赖和隔离研究环境不在清理范围内。

新包构建前保留现有可用包。构建与测试日志应保存到有日期的临时目录；重要结果及局限另写入项目记录，而不是反复保留多套完整运行副本。

## 当前交付口径

源码以 `main` 为准，运行包必须记录具体提交与文件清单。旧包不自动获得后来提交的编辑器和案例功能。另一台电脑先完成真实的启动、导入、改参重算、导出及退出；是否补做断网与无开发环境测试，取决于拟声明的运行能力。项目自有代码许可证、署名和公开发行权限仍按团队确认结果处理。
