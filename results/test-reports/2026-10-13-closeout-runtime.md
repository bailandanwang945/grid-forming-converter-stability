# 2026-10-13：本地整理与结项候选收尾

## 范围

本轮只整理本地重复产物、校准交付说明、恢复真实分析流程测试及构建当前版本的Windows内部候选。作者基线、模型方程和未闭合研究问题不变；不新增潮流、短路、工程CAD或稳定性定理。

## 已完成的整理

- 经逐文件SHA-256核对后删除11个白名单目录，净释放1,664,629,838 bytes（约1.55 GiB）。
- 10个历史ZIP及32个额外或修改文件均保留，整理后独立复核指纹一致。论文、作者代码、研究环境、开发依赖和结果未删除。
- 本地清单与保存内容位于`output/release/local-history/20261012/`，不提交到Git。源码说明和工具见`docs/software/LOCAL_WORKSPACE.md`及`scripts/clean_local_workspace.ps1`；工具默认只列计划。

## 已完成的测试

| 检查 | 结果及边界 |
| --- | --- |
| 2026-10-12非MATLAB统一入口 | Python 322项及另外四个成功阶段保留；浏览器阶段因旧测试交互失败，因此该次总结果仍为失败 |
| 2026-10-13最终非MATLAB统一入口 | Python 323项通过；生产构建、工程连接检查、案例/编辑器、启动器、真实浏览器六阶段全部通过，`PASS=6 FAIL=0 SKIP=1`，退出0；MATLAB明确跳过 |
| 真实浏览器修补后重跑 | 退出0，`BROWSER_E2E_SMOKE_OK`；低频网络441点扫描、案例往返、拒绝编辑/导入保留、报告和平均值模型分析完整执行 |
| 采样控制与启动器 | 28项相关测试通过；格式整理后启动器4项再次通过，不累计重复测试为新增用例 |
| 代码与脚本检查 | 两个Python文件Ruff与格式检查通过；构建脚本Windows PowerShell 5.1语法与旁证字段只读复核通过 |
| 整理记录重跑保护 | 默认按执行日期保存；已存在记录另加时间戳，实际只列计划重跑后原文件SHA-256未变 |

修补限于测试如何操作当前编辑器，没有模拟分析返回值，也未放宽线路数量、完整案例和历史断言。启动器新增一次真实`sampled-command`调用，核对一个0.1 ms、全局同步dq、零步延迟工况的14维谱及有限数值；这不是全参数扫描或论文定理验证。

本地日志：`tmp/closeout-20261012/verification.log`、`tmp/closeout-20261013/browser-second.log`、`tmp/closeout-20261013/verification-final.log`。最终统一入口退出0并输出`VERIFY_ALL_OK_WITH_SKIPS`；成品结果如下。

## 当前Windows内部候选

| 项目 | 实际记录 |
| --- | --- |
| 版本 | `0.5.0-closeout-dev-20261013` |
| 固定源码提交 | `1b6ab540e7b89529d13d16022bd8217cc32120da` |
| 构建时工作树 | 干净，`workingTreeDirty=false`；后续交付记录提交不改变该包源码来源 |
| ZIP | `output/release/GFM-Stability-Platform-0.5.0-closeout-dev-20261013-windows-x64.zip` |
| ZIP大小 | 71,960,740 bytes（约72 MB） |
| 解压目录大小 | 165,175,618 bytes |
| ZIP SHA-256 | `0cdca235ddab81663cd80386fd31f230f0917829b85700a21ce0136c1624b775` |
| 清单与组件 | 1053个受哈希约束文件，另有自排除的release-manifest.json；第三方声明88项 |
| 成品运行 | 真实可执行程序复算通过，`GFM_RELEASE_SMOKE_OK`、`GFM_RELEASE_BUILD_OK`，实际端口18080退出后无监听 |
| ZIP独立复核 | 对ZIP中全部1053个清单文件流式比较大小与SHA-256，核对版本、提交、清单外文件及运行旁证哈希，`PACKAGE_ZIP_INTEGRITY_OK`，退出0 |

运行旁证与构建摘要分别位于同一输出目录的`…-runtime-evidence.json`及`…-build-summary.json`，不再随构建中间文件删除。运行旁证SHA-256为`ebc8f80fee5269efa238c360e70ea67f1bc014a6fe7c675dd151556fee59d598`，格式1.7；新增采样控制检查为1工况/14维，16状态模型与42/39/3层级扫描计数保持一致。构建日志与ZIP核查日志保存在`tmp/closeout-20261013/`。

新包包含`CASE_WORKFLOW.md`、`NETWORK_EDITOR.md`和`DEMO.md`。解压后双击平台程序即可试用；源码协同继续拉取main，ZIP另行分享，不把本地生成物直接加入源码Git仓库。本次未创建GitHub正式发行版。

## 本轮不宣称的能力

- 不以读取Sienna/MathWorks冻结记录代替本日重新执行Julia或MATLAB；MATLAB本轮明确跳过。
- 不将本机打包或测试等同于另一台电脑已成功运行，更不等同于物理断网实测。
- 不替团队选择项目许可证，也不发布正式公开版本。
- 浏览器检查记录了D–X热图底部图例的轻微重叠，尚未修复；不宣称全站视觉问题已清零。
