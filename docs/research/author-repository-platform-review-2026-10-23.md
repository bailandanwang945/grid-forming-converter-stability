# 论文作者代码与本地平台改进审查

2026-10-23 审查记录，涵盖论文 v1、论文作者代码和平台实现。后续接入见 [AverageDQ 分散式判据筛查](../software/AVERAGE_DQ_DECENTRALIZED_SCREENING.md)。

## 结论

最有价值的下一步，是让自定义模型完成原始dq、功率极坐标、虚拟导纳补偿、混合动态整形四种表述的对照，并把分散式小增益/小相位筛查与闭环极点、时域响应接到同一次输入上。目前平台已有许多计算模块，主要缺口是通用化和集成，不是从头重写算法，也不是再找一张网络拓扑图。

刚新增的自定义端口扇形性功能只检查原始Yc和Znet；它尚不能替代论文的整形后混合判据。变换改善的是判据适用性和保守性，不是物理系统稳定性；改变分析表述不得被解释为给控制器增加了实际补偿或把失稳工况变稳定。

## 来源和版本

- 用户PDF：`D:/dc/Decentralized Small Gain and Phase Stability Conditions for Grid-Forming Converters Limitations and Extensions_billingual(2).pdf`。18页，英文与中文页交替；PDF链接指向arXiv:2510.20544v1。核读英文PDF第11页式(17)及第13页算例图文，并核对提取文本。不能直接把本地v2文档中新增或修正的内容当成这份PDF的原文。
- 作者仓库：[diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters)。README明确指向同名论文和Simplus依赖。
- 项目已用基线：v1.0.0，`ef67c7a4ac84e4e1142e95b072d241db89eb64ba`。
- 本轮在线main：`e191ff154284227c79fe656752b342e653ea6da0`，提交时间2026-07-21T15:31:57Z。
- 两个ZIP均通过CRC验证，逐文件SHA-256登记在 `references/source/cifelli-author-review/manifest.json`。各15个文件；比较显示只有GridFormingVSI.m改变，内容是作者修改声明、BSD-3-Clause来源提示和文件尾换行，算法未变。
- 归档同时保留MIT许可证；GridFormingVSI.m声明派生自BSD-3-Clause的Simplus，后续使用必须保留相应归属。
- 没有在本轮执行MATLAB/Simplus。以下区分源码确认、小型数值核查和待实施建议，不声称完成作者整套仿真复现。

## 作者方法与平台对应关系

| 作者实现 | 可借鉴的方法 | 本地已有内容 | 目前差距 |
|---|---|---|---|
| UserMain.m、三个xlsm、GridFormingVSI.m | 先建工作点，再形成设备与网络模型 | 自定义16状态工作点、固定Fig.8频响和来源清单 | 自定义模型不是作者同一套模型；尚无通用作者工作簿导入/完整多设备工作点 |
| dec_conditions_inf_bus.m 的四个case | 原始dq、虚拟导纳补偿、功率极坐标、混合动态整形 | MATLAB的buildPowerPolarLinearization/buildMixedLoopShapingSamples；Python固定Fig.8的_build_shaped_responses | 未通用接到自定义模型/网页四方案对照 |
| sigma与相位上下界图 | 同频率比较增益、相位及覆盖状态 | Python sampled_decentralized_screening、Fig.8核查界面 | 自定义设备界面目前只有原始扇形性，未连接完整整形后筛查 |
| compute_phases.m、nrange_no_plot.m | 用数值域而非普通特征值角度计算矩阵相位 | 严格扇形相位的广义Hermitian特征值算法、相位分支追踪 | 新的自定义扇形性面板未展示相位界；准/半扇形仍有理论和数值边界 |
| kron_reduction_dq.m、dec_conditions_multibus.m | 保留设备端口，消去无设备节点，逐设备显示相位限制 | dq_network_compiler有条件数门和solve形式的Kron；有多设备采样判据代数核心 | 多台设备工作点、端口模型、动态整形与闭环验证尚未连通，不能宣称支持完整IEEE14复现 |

## 按收益排序的改进

### P0：自定义模型四种表述与变换前后对照

把固定Fig.8内核里的思路提炼为接收真实工作点、设备端口Yc、网络Ynet的通用模块；核对论文v1/v2、作者单机/多机脚本与项目已有修正版，不直接复制公式片段。

每个方案统一给出扇形分类、相位区间、增益/相位裕度和未覆盖频带。混合方案按式(17)保持E常数，仅对C/F进行低通/高通混合，W提供额外权重。截止频率0.5Hz、虚拟补偿R=0.01/X=0.1是作者示例设置，不能当作所有模型通用的最优参数。

最低验证要求：同一工作点与电流符号下重算，检查变换矩阵病态；检验

`Jc=(E*Yc+C)*F`, `Jnet=(E*Ynet-C)*F`

及逐频率互联恒等式

`Jc+Jnet = E*(Yc+Ynet)*F`。

该代数恒等式是必要的一致性检查，不单独证明动态等价或定理全部前提。分析变换参数不得修改物理控制参数；底层物理闭环极点结果应保持同一归属。

相关本地文件：`backend/core/fig8_kernel.py`、`backend/core/average_dq_model.py`、`src/buildMixedLoopShapingSamples.m`、`apps/web/src/AverageDQWorkbench.tsx`。

### P0：把小增益、小相位和扇形性显示成不同层次

对整形后的响应复用 `backend/core/sampled_decentralized_screening.py`，而非重新写一份相位算法。

显示：增益条件通过、相位条件通过、两者均通过、未覆盖、数值待定。多设备时不能遗漏设备相位合并跨度小于π这一项。所有频点的两项条件没有必要同时通过：混合条件允许每个频点由适用的一项覆盖，但仍须满足定理前提和连续全频要求。

同屏显示闭环极点/时域参照。结论措辞应区分“充分条件确认的覆盖”“判据未覆盖”“闭环参考稳定/失稳”“数值待定”，尤其不能把判据未覆盖当作失稳。

### P1：定理前提可追溯检查

目前Fig.8和多设备采样模块明确把 `theorem_status` 保留为 `not-evaluated-by-sampled-api`，这是正确限制。下一步应尽可能把“未核验”变成有模型证据的逐项检查：

- 开环稳定性与proper性。
- 变换定义良好、可逆与病态区间。
- 整形网络逆稳定性。论文特别提醒，带C项的网络变换可以改变该对象的稳定性。
- 右半平面极零相消及内部稳定性相关条件。
- 零频、无穷远端点和覆盖范围。

不能让用户勾选几个布尔框就写“定理通过”；频响数组本身不包含足够的动态模型证据。

### P1：真正重新求值的频率加密和边界追踪

作者默认0.001Hz至10000Hz的1000点对数网格。现在自定义页面最多200个显式频点；Fig.8灵敏度程序对固定1000点取子网格。二者都不能自动排除窄频段漏检。

建议把扇形分离裕度、增益/相位裕度接近零、分类变化、相位分支跳变和网络病态作为加密触发条件，在新频点真正求传递矩阵。输出频率包络/边界区间及预算耗尽原因。已有MATLAB `refineMixedGainPhaseFrequencyGrid`、`verifyHalfPlanePhaseBranchIntervals` 和频响导数模块可作本地参考；不是平台完全没有研究这些方法，而是当前Python网页流程未完整接通。

加密只能提升筛查分辨率；缺少区间上界和端点证据时，不能升级为连续全频证明。

### P1：统一可复现基准，避免再混淆来源

建立三层案例标签：作者原模型/固定夹具、平台自建模型、拓扑或参数适配案例。为每个结果保存输入哈希、方程/模型版本、工作点、标幺基准、频率网格、变换参数、容差和求解方法。

固定Fig.8稳定D=0.5与失稳D=0.05两工况继续作论文回归。论文所写1.2Hz与现有固定谱约0.578Hz的差异已有本地审查，不应通过改数值抹平。Sienna案例不应作为同一论文模型的替代。

### P2：从双机接通后再推进IEEE14

作者提供的是改进的IEEE14工作簿，论文v2指出GFM位于2/3/6/8号母线；不能用任意MATPOWER case14拓扑替换后就称为原算例。

先用两个已验证设备完成工作点、统一dq与标幺、电流符号、网络端口次序、Kron消元、块对角E/C/F整形、多设备判据和全闭环验证，再扩展到作者IEEE14。平台已有网络编译器和多设备代数核心可复用，缺口集中在设备和动态系统组装。

## 不应直接照搬的作者代码

1. `check_sectoriality.m`先形成 `eig(A*inv(A'))`，对奇异A不适用；后面采用-1e-4/-1e-6绝对阈值，缺少尺度不变性和保守分类。
2. `compute_phases.m`依据500点数值域边界和最大角间隙求相位。适合作为独立对照，但不能代替当前平台严格扇形相位的广义特征值算法和分支证据。
3. 非扇形时填入 `[-2*pi,2*pi]` 是绘图哨兵，不是合法矩阵相位区间；正式接口应继续返回不可用原因。
4. Kron约简里的显式inv和无限大电源的1e14近似，不宜替换平台已采用的solve、条件数门和精确小信号接地。
5. 多机脚本主要画相位界，各设备相位总跨度聚合的相关绘图代码被注释。应以论文定理和已有多设备模块为准，保留总跨度检查。

### 固定阈值的小型反例

取 `A=1e-8*[[0.1,1],[0,0.1]]`。其数值域是圆心1e-9、半径5e-9的圆盘，原点严格位于内部，因此不可能严格扇形。

`eig(A+A*)=[-8e-9,1.2e-8]`，两个值均大于作者第一处分支的-1e-4阈值，所以该分支会接受。平台归一化分类返回 `non-sectorial`。

本轮只用Python独立核算了这处分支公式，没有执行MATLAB原函数。完整结果见 `output/research/author-repo-review/tolerance-counterexample.json`。这证明固定绝对阈值存在尺度误判风险，不代表作者论文全部数值结果错误。

## 推荐实施次序

第一批：自定义模型四方案对照 + 整形后采样混合判据 + 同输入极点交叉核对，保持现有原始端口扇形性作为基线。

第二批：模型前提检查 + 相位分支/频率加密 + 零频和高频端点诊断 + 完整结果来源记录。

第三批：双机与作者IEEE14，且必须先完成设备工作点和动态组装，不能只增加画布节点。

## 可复核入口

- [固定作者单机脚本](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters/blob/e191ff154284227c79fe656752b342e653ea6da0/dec_conditions_inf_bus.m)
- [固定作者多机脚本](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters/blob/e191ff154284227c79fe656752b342e653ea6da0/dec_conditions_multibus.m)
- [固定作者扇形性函数](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters/blob/e191ff154284227c79fe656752b342e653ea6da0/check_sectoriality.m)
- 本地规范：`docs/specs/algorithms/sampled-decentralized-screening.md`。
- 本地频率差异核查：`docs/research/fig8-frequency-discrepancy-audit.md`。
