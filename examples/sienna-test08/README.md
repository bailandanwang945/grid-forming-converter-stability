# Sienna Test08：构网型变流器两母线案例

## 从哪里打开

- `platform-cases/01-network.json`：平台“网络建模”→“导入案例”→“验证拓扑并分析”。含网络图布局。
- `platform-cases/02-average-dq.json`：平台“设备与控制”→“导入案例”→“运行平均值 dq 分析”。

运行仓库根目录的 [启动平台.bat](../../启动平台.bat)，打开终端显示的平台地址，按上述步骤导入 JSON。分析完成后可从页面导出报告和结果 JSON。

## 原始来源与拓扑

固定来源：

1. [PowerSimulationsDynamics.jl v0.16.2](https://github.com/Sienna-Platform/PowerSimulationsDynamics.jl/tree/v0.16.2)，commit `dfb56d80b7a019b2d287f1da4d65157d6de134fa`。
2. [PowerSystemCaseBuilder.jl v2.6.0](https://github.com/Sienna-Platform/PowerSystemCaseBuilder.jl/tree/v2.6.0)，commit `f11aa437e6cd3c982e3a6aedca290a43a9be7220`。

原案例名 `psid_test_vsm_inverter`，测试文件 `test/test_case_VirtualSynchMachine.jl`；组网函数 `src/library/psidtest_library.jl` 中 `build_psid_test_vsm_inverter`。
原网络文件 `test/data_tests/OMIB_DARCO_PSR.raw`；PSCAD工程及参考CSV在 `test/benchmarks/pscad/Test08/`。

```text
VSM变流器（2.75MVA）—母线102—线路R+jX—母线101—无限大电网
```

原网络是230kV两母线、无负荷。原始系统基准100MVA，线路R=0，X=0.075pu；变流器P=1.375MW，即设备基准0.5pu。
本平台统一使用2.75MVA基准，故线路X=0.075×2.75/100=0.0020625pu，不得直接把0.075填入设备基准。

## 适配范围与参数来源

这两个可导入案例是**上游网络拓扑 + 平台默认控制模型**，用于开始建模和观察稳定性；并非原19状态模型的逐参数复现。

| 参数 | 本案例 | 来源/解释 |
|---|---|---|
| 母线、接线、额定电压 | 2母线、1线路、1VSM、1无限大电源，230kV | 原RAW网络 |
| 容量、P给定 | 2.75MVA、0.5pu | 原RAW |
| 系统频率 | 50Hz | 原RAW头；与原冻结特征值采用60Hz存在差异 |
| 线路 | R=0、X=0.0020625pu | 原RAW按容量基准换算 |
| 无限大电源 | 1pu、0度 | 平台默认近似；原RAW母线101电压1.00001pu |
| Q给定 | 0.1pu | 平台默认；原RAW初始Q=0，不声称等同原工作点 |
| VSM惯性、阻尼、有功测量延迟 | 2s、60、0.1s | 平台默认；未套用原VSM阻尼400等参数 |
| LCL、双PI、虚拟阻抗、调制延迟、Q滤波 | 02-average-dq.json的完整parameters | 全部来自平台default_average_dq_parameters，非Sienna参数 |

原模型含PLL、主动阻尼和不同外环/内环结构。平台低频模型只有角度/频率/有功测量动态；设备工作区是16状态模型。未执行Julia或PSCAD。本案例的小相角扰动也不等于上游P_ref=0.5→0.7阶跃。

## 本次计算

两套适配模型均成功计算，闭环极点均显示失稳；不为得到稳定结果而修改参数。

| 模型 | 主导极点（1/s） | 振荡频率 |
|---|---|---|
| 低频降阶适配 | 32.7681 ± j78.3754 | 12.4738Hz |
| 16状态平均值dq适配 | 11.8104 ± j25.6165 | 4.0770Hz |

报告和JSON同时保留极点、时域响应及各模型适用范围。原19状态Python转写审计通过（60Hz冻结参考）：初值残差约5.40e-11，特征值最大匹配误差约1.55e-4/s，计算特征值均在左半平面。该结果只核查原方程转写；不能证明16状态适配与原模型等价，也不是本机运行Julia/PSCAD的证明。

下一步若需用作论文的第三方复现，应单独运行原Julia/PSCAD模型，并完成频率、控制结构、工作点和扰动方式对齐；当前文件可直接用于平台建模教学与适配参数分析。
