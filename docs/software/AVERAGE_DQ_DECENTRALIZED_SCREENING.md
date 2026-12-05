# AverageDQ 分散式判据筛查

本地 AverageDQ 分析在同一已求得的 16 状态工作点上，增加四种频域表述对照：原始 dq、虚拟导纳补偿、功率极坐标和混合动态整形。各表述使用原有 `port_admittance` 设备响应及解析 RL 外部线路导纳；混合整形默认采用作者脚本示例的 0.5 Hz 截止频率、`Rv=0.01 pu`、`Xv=0.1 pu`。这些示例设置不是针对该模型优化所得。

变换约定与归档的作者 v1.0.0 `dec_conditions_inf_bus.m` 一致：

```text
Jc   = (E Yc + C) F
Jnet = (E Ynet - C) F
Jc + Jnet = E (Yc + Ynet) F
```

电流以网络流入设备为正。功率极坐标采用 `q = vq*id - vd*iq`。混合整形使用 `C=Hlp*C0`、`F=Hlp*F0+Hhp*inv(Yv)*inv(E)`。代码通过线性求解计算逆矩阵，并记录 `cond(F)` 与归一化互联残差；变换失败的样本不进入判据，整项标为数值待定。

结果中的小增益/小相位状态是有限采样频点上的代数筛查。当前 API 将定理状态固定标为 `not-evaluated-by-sampled-api`，没有验证开环稳定性、有理/适当性、无右半平面抵消、网络逆稳定性或连续全频覆盖。非覆盖只能说明该采样筛查未满足充分条件，不能据此判定闭环失稳。物理闭环极点来自同一个未变更的 16 状态模型，整形只改变分析坐标和判据表达。

## 公式来源

Cifelli 与 Anta 的论文及四种变换的单机脚本见[论文 v1](https://arxiv.org/abs/2510.20544v1)和[固定版本脚本](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters/blob/ef67c7a4ac84e4e1142e95b072d241db89eb64ba/dec_conditions_inf_bus.m)。
- 作者仓库 [diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters)。归档 tag 与在线 main 的版本和 SHA-256 记录在 `references/source/cifelli-author-review/manifest.json`。

实现入口：`backend/core/average_dq_loop_shaping.py`；结果随 `/api/average-dq/analyze` 返回，并展示于 AverageDQ 工作区和 HTML 报告。此功能目前仅支持现有单 VSM、单 RL 线路、无穷大母线模型，不代表作者算例复现或多机 IEEE14 完整验证。
