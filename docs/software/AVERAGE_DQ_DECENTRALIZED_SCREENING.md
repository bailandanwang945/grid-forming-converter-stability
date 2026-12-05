# AverageDQ 分散式判据筛查

本地 AverageDQ 分析在同一已求得的 16 状态工作点上，增加四种频域表述对照：原始 dq、虚拟导纳补偿、功率极坐标和混合动态整形。各表述使用原有 `port_admittance` 设备响应及解析 RL 外部线路导纳；混合整形默认采用作者脚本示例的 0.5 Hz 截止频率、`Rv=0.01 pu`、`Xv=0.1 pu`。这些示例设置不是针对该模型优化所得。

变换约定与归档的作者 v1.0.0 `dec_conditions_inf_bus.m` 一致：

```text
Jc   = (E Yc + C) F
Jnet = (E Ynet - C) F
Jc + Jnet = E (Yc + Ynet) F
```

电流以网络流入设备为正，取 `P=vd*id+vq*iq`、`Q=vq*id-vd*iq`。分别对电流与电压求偏导可得 `E` 与 `C0`。线性化 `v=V[cos(θ),sin(θ)]ᵀ` 后，作者脚本使用相对幅值扰动 `ΔV/V₀`，故 `F0=[[-vq,vd],[vd,vq]]`。网络端口电流方向相反，因此使用 `-C`。

令 `J=[[0,-1],[1,0]]`，作者脚本先定义 `Yv=W⁻¹`，其中 `W=((Rv+j(f/fbase)Xv)I+Xv J)/hypot(Rv,Xv)`。虚拟导纳补偿取 `F=W`，混合整形取 `C=Hlp*C0` 与 `F=Hlp*F0+Hhp*W*E⁻¹`。直流处 `Hlp=1`、`Hhp=0`，混合整形与功率极坐标重合。基频处，`W` 在圆极化基底上的两个对角值为 `Rv/hypot(Rv,Xv)` 和 `(Rv+j2Xv)/hypot(Rv,Xv)`，可独立校验权重方向。

外部线路阻抗在同一基底上的两个值为 `R+jX(f/fbase±1)`，因此无损线路在基频处奇异。线路阻抗或 `F` 的谱条件数超过 `10¹²`、互联相对残差超过 `10⁻¹⁰` 或求解失败时，受影响频点标记为待定，所缺裕度返回 `null`。互联误差以变换后两侧响应及预期和的最大 Frobenius 范数归一化。缺失点两侧的有效小增益证据均保留。相位分支在缺失点处中断，后续不另选种子。

结果中的小增益/小相位状态是有限采样频点上的代数筛查。当前 API 将定理状态固定标为 `not-evaluated-by-sampled-api`，没有验证开环稳定性、有理/适当性、无右半平面抵消、网络逆稳定性或连续全频覆盖。非覆盖只能说明该采样筛查未满足充分条件，不能据此判定闭环失稳。物理闭环极点来自同一个未变更的 16 状态模型，整形只改变分析坐标和判据表达。

## 公式来源

- Cifelli et al., [Decentralized Small Gain and Phase Stability Conditions for Grid-Forming Converters: Limitations and Extensions](https://arxiv.org/abs/2510.20544), 用户提供 PDF 指向的 v1 论文。作者脚本示例及变换分支见本地只读归档 `references/source/cifelli-author-review/v1.0.0/dec_conditions_inf_bus.m`。
- 作者仓库 [diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters](https://github.com/diegoCifelli/Decentralized-Small-Gain-and-Phase-Stability-Conditions-for-GFM-Converters)。归档 tag 与在线 main 的版本和 SHA-256 记录在 `references/source/cifelli-author-review/manifest.json`。

实现入口：`backend/core/average_dq_loop_shaping.py`；结果随 `/api/average-dq/analyze` 返回，并展示于 AverageDQ 工作区和 HTML 报告。此功能目前仅支持现有单 VSM、单 RL 线路、无穷大母线模型，不代表作者算例复现或多机 IEEE14 完整验证。
