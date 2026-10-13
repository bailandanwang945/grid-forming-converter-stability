import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from '../apps/web/node_modules/playwright-core/index.mjs'

const candidates = [
  process.env.GFM_BROWSER_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean)
const executablePath = candidates.find(candidate => existsSync(candidate))
if (!executablePath) throw new Error('Chrome or Edge was not found for browser acceptance testing.')

const baseUrl = process.env.GFM_BASE_URL ?? 'http://127.0.0.1:5173'
const screenshotPath = resolve(process.env.GFM_SMOKE_OUTPUT ?? 'tmp/browser-smoke.png')
const browser = await chromium.launch({ headless: true, executablePath })
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 })
const reducedAnalysisRequests = []
page.on('request', request => {
  if (new URL(request.url()).pathname === '/api/reduced-order/analyze') reducedAnalysisRequests.push(request.url())
})
const exportReducedCase = async () => {
  const pending = page.waitForEvent('download')
  await page.getByRole('button', { name: '保存案例', exact: true }).click()
  const downloaded = await pending
  return JSON.parse(readFileSync(await downloaded.path(), 'utf8'))
}

try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' })

  await page.getByTestId('workspace-overview').waitFor({ timeout: 15000 })
  const overviewText = await page.getByTestId('workspace-overview').innerText()
  for (const evidence of ['稳定性核查', '系统规划', '控制设计', '本软件用于研究与教学，不作并网认证']) {
    if (!overviewText.includes(evidence)) throw new Error(`Task-oriented workspace overview is missing ${evidence}.`)
  }
  await page.screenshot({ path: resolve('tmp/browser-smoke-overview.png'), fullPage: true })
  for (const width of [900, 620]) {
    await page.setViewportSize({ width, height: 997 })
    const overviewLayout = await page.evaluate(() => ({
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      workflowColumns: getComputedStyle(document.querySelector('.workflow-grid')).gridTemplateColumns.split(' ').length,
    }))
    const expectedColumns = width <= 620 ? 1 : 2
    if (overviewLayout.documentWidth > overviewLayout.viewportWidth + 1 || overviewLayout.workflowColumns !== expectedColumns) {
      throw new Error(`Task-oriented overview does not reflow at ${width} px: ${JSON.stringify(overviewLayout)}`)
    }
  }
  await page.setViewportSize({ width: 1600, height: 1100 })
  await page.getByRole('button', { name: /开始核查/ }).click()

  await page.locator('select').first().selectOption('fig8_D_0p05')
  await page.getByRole('button', { name: /运行稳定性分析/ }).click()
  await page.locator('.metrics .metric').first().waitFor({ timeout: 30000 })
  const fig8Text = await page.locator('body').innerText()
  for (const evidence of ['0.578', '1.2', '75 个频点未覆盖']) {
    if (!fig8Text.includes(evidence)) throw new Error(`Fig. 8 page is missing ${evidence}.`)
  }

  await page.getByTestId('fig8-sensitivity-run').click()
  await page.getByTestId('fig8-sensitivity-summary').waitFor({ timeout: 30000 })
  const sensitivitySummary = await page.getByTestId('fig8-sensitivity-summary').innerText()
  for (const evidence of ['漏检未覆盖带', '最大分类变化 0 点']) {
    if (!sensitivitySummary.includes(evidence)) {
      throw new Error(`Fig. 8 sensitivity summary is missing ${evidence}.`)
    }
  }
  const sparseRow = await page.getByTestId('fig8-sensitivity-row-9').innerText()
  if (!sparseRow.includes('未检出') || !sparseRow.includes('75')) {
    throw new Error(`Nine-point counterexample is incomplete: ${sparseRow}`)
  }
  const sensitivityScope = await page.getByTestId('fig8-sensitivity-scope').innerText()
  for (const evidence of ['不生成新的频率响应', '不评价论文连续全频定理']) {
    if (!sensitivityScope.includes(evidence)) {
      throw new Error(`Fig. 8 sensitivity scope is missing ${evidence}.`)
    }
  }
  if (await page.getByTestId('fig8-sensitivity-export').isDisabled()) {
    throw new Error('Fig. 8 sensitivity JSON export is disabled after calculation.')
  }
  const sensitivityReportPromise = page.waitForEvent('popup')
  await page.getByTestId('fig8-sensitivity-report').click()
  const sensitivityReport = await sensitivityReportPromise
  await sensitivityReport.waitForFunction(
    () => document.body?.innerText.includes('漏检75个完整网格未覆盖样点'),
    null,
    { timeout: 30000 },
  )
  if (!(await sensitivityReport.locator('body').innerText()).includes('不评价论文连续全频定理')) {
    throw new Error('Fig. 8 sensitivity report is missing the continuous-frequency boundary.')
  }
  await sensitivityReport.close()
  await page.screenshot({ path: resolve('tmp/browser-smoke-fig8-echarts.png'), fullPage: true })
  console.log('[browser] Fig. 8 baseline and sampled sensitivity passed.')

  await page.getByRole('button', { name: '参数域评估' }).click()
  await page.getByText('D–SCR 参数域分类图').waitFor({ timeout: 15000 })
  const comparisonText = await page.locator('body').innerText()
  for (const evidence of ['45 点', '96 点', '35 点', '不是系统失稳']) {
    if (!comparisonText.includes(evidence)) throw new Error(`Comparison page is missing ${evidence}.`)
  }
  const comparisonDownloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /导出参数域 CSV/ }).click()
  const comparisonDownload = await comparisonDownloadPromise
  if (!comparisonDownload.suggestedFilename().endsWith('.csv')) {
    throw new Error('Same-domain CSV export failed.')
  }
  const comparisonReportPromise = page.waitForEvent('popup')
  await page.getByRole('button', { name: /打开可打印报告/ }).click()
  const comparisonReport = await comparisonReportPromise
  await comparisonReport.waitForFunction(() => document.body?.innerText.includes('未覆盖不等于失稳'), null, { timeout: 30000 })
  await comparisonReport.close()
  await page.screenshot({ path: resolve('tmp/browser-smoke-comparison.png'), fullPage: true })
  console.log('[browser] Same-domain comparison passed.')

  await page.getByRole('button', { name: '网络建模' }).click()
  await page.getByText('网络建模与拓扑校核', { exact: true }).first().waitFor({ timeout: 15000 })
  await page.getByTestId('network-graph-editor').waitFor({ timeout: 15000 })
  const initialBusNodeCount = await page.locator('.power-node.bus').count()
  await page.locator('.react-flow__edge[data-id^="line:"]').first().waitFor({ timeout: 5000 })
  const initialLineEdgeCount = await page.locator('.react-flow__edge[data-id^="line:"]').count()
  // Adding a finite-impedance branch is distinct from joining buses by an
  // ordinary ideal wire. Exercise the current explicit line tool and stable
  // electrical entity/terminal identifiers rather than visible-label classes.
  await page.getByTestId('network-connect-kind-line').click()
  const sourceBusHandle = page.getByTestId('network-node-bus-gfm').locator('.react-flow__handle[data-handleid="east"]')
  const targetBusHandle = page.getByTestId('network-node-bus-grid').locator('.react-flow__handle[data-handleid="west"]')
  await sourceBusHandle.dragTo(targetBusHandle, { force: true, timeout: 5000 })
  await page.waitForFunction(
    expected => document.querySelectorAll('.react-flow__edge[data-id^="line:"]').length === expected,
    initialLineEdgeCount + 1,
    { timeout: 5000 },
  )
  await page.getByTestId('network-undo').click()
  await page.waitForFunction(
    expected => document.querySelectorAll('.react-flow__edge[data-id^="line:"]').length === expected,
    initialLineEdgeCount,
    { timeout: 5000 },
  )
  await page.getByTestId('network-palette-bus').click()
  const networkCanvas = page.getByTestId('network-graph-editor').locator('.network-graph-canvas')
  await networkCanvas.scrollIntoViewIfNeeded()
  const placementPoint = await networkCanvas.evaluate(element => {
    const box = element.getBoundingClientRect()
    for (const y of [0.12, 0.28, 0.44, 0.6, 0.76, 0.9]) {
      for (const x of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95]) {
        const point = { x: box.x + box.width * x, y: box.y + box.height * y }
        if (point.x < 8 || point.x > innerWidth - 8 || point.y < 8 || point.y > innerHeight - 8) continue
        const hit = document.elementFromPoint(point.x, point.y)
        if (hit?.closest('.network-graph-canvas') === element && !hit.closest('.react-flow__node, .react-flow__edge')) return point
      }
    }
    throw new Error('No visible empty canvas point was found for real bus placement.')
  })
  await page.mouse.click(placementPoint.x, placementPoint.y)
  await page.waitForFunction(
    expected => document.querySelectorAll('.power-node.bus').length === expected,
    initialBusNodeCount + 1,
    { timeout: 5000 },
  )
  if (await page.locator('.power-node.bus').count() !== initialBusNodeCount + 1) {
    throw new Error('Graph editor did not add a bus to the electrical topology.')
  }
  await page.getByTestId('network-undo').click()
  await page.waitForFunction(
    expected => document.querySelectorAll('.power-node.bus').length === expected,
    initialBusNodeCount,
    { timeout: 5000 },
  )
  await page.getByTestId('network-redo').click()
  await page.getByTestId('network-undo').click()
  const firstGraphNode = page.locator('.react-flow__node').first()
  const firstGraphNodeBox = await firstGraphNode.boundingBox()
  if (!firstGraphNodeBox) throw new Error('Graph editor did not render draggable nodes.')
  await page.mouse.move(firstGraphNodeBox.x + 30, firstGraphNodeBox.y + 24)
  await page.mouse.down()
  await page.mouse.move(firstGraphNodeBox.x + 75, firstGraphNodeBox.y + 55, { steps: 5 })
  await page.mouse.up()
  await page.screenshot({ path: resolve('tmp/browser-smoke-network-model.png'), fullPage: true })
  const referenceBus = page.getByLabel('参考母线')
  if (await referenceBus.inputValue() !== 'bus-grid' || await referenceBus.locator('option').count() !== 1) {
    throw new Error('Reference bus selector must contain only grounded infinite-bus nodes.')
  }
  if (!(await page.getByRole('button', { name: '至少保留一个无限大母线', exact: true }).isDisabled())) {
    throw new Error('The last infinite bus must not be removable from the reduced-order editor.')
  }
  const lineDetails = page.locator('.model-editor details').filter({ hasText: '线路参数' })
  await lineDetails.locator('summary').click()
  const lineServiceSelect = lineDetails.getByLabel(/线路 .* 运行状态/).first()
  await lineServiceSelect.selectOption('off')
  const openLineSummary = await page.getByTestId('topology-summary').innerText()
  if (!openLineSummary.includes('2 个连通分量') || !openLineSummary.includes('0/1 条线路投运')) {
    throw new Error(`Out-of-service line was not reflected in operational connectivity: ${openLineSummary}`)
  }
  if (!(await page.locator('.react-flow__edge.out-of-service-edge').first().isVisible())) {
    throw new Error('Out-of-service line is not distinguished on the graphical canvas.')
  }
  await lineServiceSelect.selectOption('on')
  const restoredLineSummary = await page.getByTestId('topology-summary').innerText()
  if (!restoredLineSummary.includes('接线关系有效') || !restoredLineSummary.includes('1/1 条线路投运')) {
    throw new Error(`Restored line did not recover operational connectivity: ${restoredLineSummary}`)
  }
  await lineDetails.locator('summary').click()
  await page.getByTestId('reduced-n-minus-one-run').click()
  await page.getByTestId('reduced-n-minus-one-summary').waitFor({ timeout: 30000 })
  const outageSummary = await page.getByTestId('reduced-n-minus-one-summary').innerText()
  if (!outageSummary.includes('停运工况 1') || !outageSummary.includes('形成孤岛 1')) {
    throw new Error(`Radial N-1 summary is incomplete: ${outageSummary}`)
  }
  const contingencyPanelText = await page.getByTestId('reduced-n-minus-one-panel').innerText()
  for (const evidence of ['不作模态求解', '不是交流潮流 N−1 安全校核']) {
    if (!contingencyPanelText.includes(evidence)) {
      throw new Error(`N-1 scope or islanding semantics are missing ${evidence}.`)
    }
  }
  await page.getByTestId('dq-network-run').click()
  await page.getByTestId('dq-network-summary').waitFor({ timeout: 30000 })
  const dqNetworkSummary = await page.getByTestId('dq-network-summary').innerText()
  for (const evidence of ['频率样点 80', '端口母线 bus-gfm', '接地母线 bus-grid']) {
    if (!dqNetworkSummary.includes(evidence)) {
      throw new Error(`dq network compilation summary is missing ${evidence}.`)
    }
  }
  const dqNetworkPanelText = await page.getByTestId('dq-network-panel').innerText()
  for (const evidence of ['支路分块装配', '不评价闭环稳定性', '不求解潮流']) {
    if (!dqNetworkPanelText.includes(evidence)) {
      throw new Error(`dq network compilation panel is missing ${evidence}.`)
    }
  }
  await page.locator('.power-node.gfm').click()
  await page.getByTestId('graph-inspector').getByLabel('阻尼 D / p.u.').fill('0.05')
  await page.getByRole('button', { name: /验证拓扑并分析/ }).click()
  await page.locator('.metrics .metric').first().waitFor({ timeout: 30000 })
  if (await page.getByTestId('reduced-view-results').getAttribute('aria-selected') !== 'true') {
    throw new Error('Reduced-order analysis did not focus the result view after a successful run.')
  }
  const firstStatus = await page.locator('.metrics .metric').first().locator('strong').innerText()
  if (firstStatus !== '失稳') throw new Error(`Expected low-damping case to be unstable, got ${firstStatus}.`)

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /保存案例/ }).click()
  const download = await downloadPromise
  const savedCasePath = await download.path()
  if (!download.suggestedFilename().endsWith('.gfm-case.json') || !savedCasePath) {
    throw new Error('Versioned case export failed.')
  }
  const savedCase = JSON.parse(readFileSync(savedCasePath, 'utf8'))
  if (savedCase.schema_version !== 'gfm-reduced-order-case/1.1'
      || savedCase.diagram_layout?.schema_version !== 'gfm-network-diagram-layout/1.0'
      || Object.keys(savedCase.diagram_layout?.node_positions ?? {}).length === 0) {
    throw new Error('Case export did not preserve the separate graphical layout contract.')
  }
  const invalidLayoutCasePath = resolve('tmp/browser-smoke-invalid-layout.gfm-case.json')
  const invalidLayoutCase = structuredClone(savedCase)
  const firstLayoutKey = Object.keys(invalidLayoutCase.diagram_layout.node_positions)[0]
  invalidLayoutCase.diagram_layout.node_positions[firstLayoutKey].x = 'not-a-number'
  writeFileSync(invalidLayoutCasePath, JSON.stringify(invalidLayoutCase), 'utf8')
  await page.getByTestId('reduced-view-editor').click()
  await page.locator('.model-editor details').filter({ hasText: '线路参数' }).locator('summary').click()
  const caseBeforeSelfLoop = await exportReducedCase()
  const requestsBeforeSelfLoop = reducedAnalysisRequests.length
  await page.getByLabel('末端').first().selectOption('bus-gfm')
  await page.locator('.editor-message').filter({ hasText: '线路首末端不能为同一母线' }).waitFor({ timeout: 15000 })
  if (!(await page.locator('.editor-message').innerText()).includes('原线路保持不变。')) {
    throw new Error('Invalid self-loop topology did not return an understandable validation error.')
  }
  assert.deepEqual(await exportReducedCase(), caseBeforeSelfLoop, 'Refused self-loop reconnection must preserve the complete current case.')
  assert.equal(reducedAnalysisRequests.length, requestsBeforeSelfLoop, 'The self-loop must be blocked before invoking the real solver.')
  await page.locator('select').first().selectOption('reduced-smib-stable')
  await page.waitForTimeout(150)
  // Build a genuine edit-history entry before the rejected import. Failure
  // must not overwrite electrical input, diagram, settings, or undo/redo.
  await page.locator('.power-node.gfm').click()
  await page.getByTestId('graph-inspector').getByLabel('阻尼 D / p.u.').fill('61')
  const caseBeforeRejectedImport = await exportReducedCase()
  const historyBeforeRejectedImport = {
    undo: await page.getByTestId('network-undo').isEnabled(),
    redo: await page.getByTestId('network-redo').isEnabled(),
  }
  assert.equal(historyBeforeRejectedImport.undo, true, 'A real parameter edit must establish undo history before rejection.')
  await page.locator('input.hidden-input').setInputFiles(invalidLayoutCasePath)
  await page.locator('.error').waitFor({ timeout: 15000 })
  if (!(await page.locator('.error').innerText()).includes('坐标必须是有限数值')) {
    throw new Error('Invalid diagram coordinates were not rejected with an understandable error.')
  }
  assert.deepEqual(await exportReducedCase(), caseBeforeRejectedImport, 'Rejected import must preserve the complete current case.')
  assert.deepEqual({
    undo: await page.getByTestId('network-undo').isEnabled(),
    redo: await page.getByTestId('network-redo').isEnabled(),
  }, historyBeforeRejectedImport, 'Rejected import must preserve undo/redo availability.')
  await page.locator('input.hidden-input').setInputFiles(savedCasePath)
  const dampingInput = page.locator('.model-editor details').filter({ hasText: 'VSM 控制参数' }).getByLabel('阻尼 D / pu').first()
  let restoredDamping = Number(await dampingInput.inputValue())
  for (let attempt = 0; attempt < 30 && restoredDamping !== 0.05; attempt += 1) {
    await page.waitForTimeout(100)
    restoredDamping = Number(await dampingInput.inputValue())
  }
  if (restoredDamping !== 0.05) {
    throw new Error(`Case import did not restore damping; got ${restoredDamping}.`)
  }
  await page.getByRole('button', { name: /验证拓扑并分析/ }).click()
  await page.locator('.metrics .metric').first().waitFor({ timeout: 30000 })
  if (await page.locator('.metrics .metric').first().locator('strong').innerText() !== '失稳') {
    throw new Error('Reloaded case did not reproduce its stability classification.')
  }

  await page.getByRole('button', { name: '重算参数平面' }).click()
  await page.locator('.scan-summary').waitFor({ timeout: 30000 })
  const scanText = await page.locator('.scan-summary').innerText()
  if (!scanText.includes('总点数 441') || !scanText.includes('稳定') || !scanText.includes('失稳')) {
    throw new Error(`D-X scan summary is incomplete: ${scanText}`)
  }

  const reportPromise = page.waitForEvent('popup')
  await page.getByRole('button', { name: /生成分析报告/ }).click()
  const reportPage = await reportPromise
  await reportPage.waitForFunction(() => document.body?.innerText.includes('不是完整 dq'), null, { timeout: 30000 })
  const reportText = await reportPage.locator('body').innerText()
  if (!reportText.includes('0.05')) throw new Error('Report did not retain the custom damping parameter.')
  await reportPage.close()

  await page.getByTestId('reduced-view-editor').click()
  await page.getByLabel('低频模型初始相角扰动').fill('2')
  if (await page.getByTestId('reduced-view-results').isEnabled()) {
    throw new Error('Reduced-order result remained available after changing a simulation input.')
  }
  await page.getByRole('button', { name: /验证拓扑并分析/ }).click()
  await page.locator('.metrics .metric').first().waitFor({ timeout: 30000 })
  console.log('[browser] Reduced-order workflow passed.')

  await page.getByRole('button', { name: '设备与控制' }).click()
  await page.getByText('16 状态平均值 dq 模型').waitFor({ timeout: 15000 })

  await page.setViewportSize({ width: 1078, height: 997 })
  await page.waitForTimeout(200)
  const responsiveLayout = await page.evaluate(() => {
    const controls = document.querySelector('.controls')?.getBoundingClientRect()
    const workspace = document.querySelector('.workspace')?.getBoundingClientRect()
    const parameterGrid = document.querySelector('.controls .parameter-grid')?.getBoundingClientRect()
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      controlsLeft: controls?.left ?? Number.NaN,
      controlsRight: controls?.right ?? Number.NaN,
      workspaceLeft: workspace?.left ?? Number.NaN,
      workspaceTop: workspace?.top ?? Number.NaN,
      controlsTop: controls?.top ?? Number.NaN,
      parameterGridRight: parameterGrid?.right ?? Number.NaN,
    }
  })
  if (responsiveLayout.documentWidth > responsiveLayout.viewportWidth + 1) {
    throw new Error(`Average-dq page has horizontal overflow at 1078 px: ${JSON.stringify(responsiveLayout)}`)
  }
  if (responsiveLayout.parameterGridRight > responsiveLayout.controlsRight + 1) {
    throw new Error(`Average-dq parameter grid escapes its panel: ${JSON.stringify(responsiveLayout)}`)
  }
  if (responsiveLayout.workspaceLeft < responsiveLayout.controlsRight + 20) {
    throw new Error(`Average-dq columns overlap or lose their intended gutter at 1078 px: ${JSON.stringify(responsiveLayout)}`)
  }
  if (Math.abs(responsiveLayout.workspaceTop - responsiveLayout.controlsTop) > 1) {
    throw new Error(`Average-dq columns are not top-aligned at 1078 px: ${JSON.stringify(responsiveLayout)}`)
  }
  await page.screenshot({ path: resolve('tmp/browser-smoke-average-dq-responsive.png'), fullPage: true })
  await page.setViewportSize({ width: 1600, height: 1100 })

  const analysisTab = page.getByRole('tab', { name: '模型分析' })
  const studiesTab = page.getByRole('tab', { name: '研究验证' })
  if (await analysisTab.getAttribute('aria-selected') !== 'true') {
    throw new Error('Average-dq workbench does not open in the model-analysis view.')
  }
  if (await page.getByTestId('average-dq-ablation-fixed-scope').isVisible()) {
    throw new Error('Average-dq fixed studies compete with the default model-analysis view.')
  }
  await studiesTab.click()
  if (await studiesTab.getAttribute('aria-selected') !== 'true') {
    throw new Error('Average-dq research-validation view did not become active.')
  }
  if ((await page.getByTestId('study-status-hierarchy').innerText()) !== '未运行') {
    throw new Error('Average-dq hierarchy task did not start in the not-run state.')
  }
  await page.getByTestId('study-result-empty').waitFor({ timeout: 15000 })
  if (await page.locator('.average-dq-workbench > .controls').isVisible()) {
    throw new Error('Average-dq editable parameters remain visible in the fixed-study context.')
  }
  if (await page.locator('.study-task-actions:visible').count() !== 1) {
    throw new Error('Average-dq study launcher does not keep exactly one task action panel in focus.')
  }
  await page.setViewportSize({ width: 900, height: 997 })
  const studyLayout = await page.evaluate(() => {
    const launcher = document.querySelector('.study-launcher')
    return {
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      launcherColumns: launcher ? getComputedStyle(launcher).gridTemplateColumns.split(' ').length : 0,
    }
  })
  if (studyLayout.documentWidth > studyLayout.viewportWidth + 1 || studyLayout.launcherColumns !== 2) {
    throw new Error(`Average-dq fixed-study layout does not reflow at 900 px: ${JSON.stringify(studyLayout)}`)
  }
  await page.screenshot({ path: resolve('tmp/browser-smoke-average-dq-studies-responsive.png'), fullPage: true })
  await page.setViewportSize({ width: 1600, height: 1100 })

  await page.getByTestId('study-select-ablation').click()
  const ablationScope = page.getByTestId('average-dq-ablation-fixed-scope')
  await ablationScope.waitFor({ timeout: 15000 })
  const ablationScopeText = await ablationScope.innerText()
  for (const evidence of ['D=60', 'X=0.1 p.u.', '19 点']) {
    if (!ablationScopeText.includes(evidence)) {
      throw new Error(`Average-dq fixed ablation scope is missing ${evidence}.`)
    }
  }

  await page.getByTestId('average-dq-ablation-run').click()
  await page.getByTestId('average-dq-ablation-results').waitFor({ timeout: 45000 })
  if ((await page.getByTestId('study-status-ablation').innerText()) !== '已完成') {
    throw new Error('Average-dq ablation task did not expose its completed state.')
  }
  const ablationSummaryText = await page.getByTestId('average-dq-ablation-summary').innerText()
  if (!/固定消融点数\s+19/.test(ablationSummaryText)
      || !/整体稳定 \/ 失稳\s+5 \/ 14/.test(ablationSummaryText)) {
    throw new Error(`Average-dq ablation summary is incomplete: ${ablationSummaryText}`)
  }
  await page.getByTestId('average-dq-ablation-row-baseline').waitFor({ timeout: 15000 })
  await page.getByTestId('average-dq-ablation-row-voltage_pi__2').waitFor({ timeout: 15000 })
  const trackingBoundaryText = await page.getByTestId('average-dq-ablation-tracking-boundary').innerText()
  for (const evidence of ['不是全局指派唯一性证明', '当前固定状态', '不证明唯一因果']) {
    if (!trackingBoundaryText.includes(evidence)) {
      throw new Error(`Average-dq ablation tracking boundary is missing ${evidence}.`)
    }
  }

  const ablationExport = page.getByTestId('average-dq-ablation-export')
  if (await ablationExport.isDisabled()) {
    throw new Error('Average-dq ablation JSON export is still disabled after calculation.')
  }

  await page.getByTestId('study-select-boundary').click()
  await page.getByTestId('average-dq-boundary-run').click()
  await page.getByTestId('average-dq-boundary-results').waitFor({ timeout: 45000 })
  const boundarySummaryText = await page.getByTestId('average-dq-boundary-summary').innerText()
  if (!/冻结单因素路径\s+4/.test(boundarySummaryText)
      || !/附加模态 \/ 整体边界收敛\s+4 \/ 4/.test(boundarySummaryText)
      || !/两类边界一致\s+4 \/ 4/.test(boundarySummaryText)) {
    throw new Error(`Average-dq boundary summary is incomplete: ${boundarySummaryText}`)
  }
  for (const factor of ['voltage_pi', 'current_pi', 'converter_side_reactance', 'grid_side_reactance']) {
    await page.getByTestId(`average-dq-boundary-row-${factor}`).waitFor({ timeout: 15000 })
  }
  const boundaryInterpretation = await page.getByTestId('average-dq-boundary-interpretation').innerText()
  for (const evidence of ['不证明唯一因果', '论文定理边界', '硬件稳定性确认']) {
    if (!boundaryInterpretation.includes(evidence)) {
      throw new Error(`Average-dq boundary interpretation is missing ${evidence}.`)
    }
  }
  if (await page.getByTestId('average-dq-boundary-export').isDisabled()) {
    throw new Error('Average-dq boundary JSON export is still disabled after calculation.')
  }
  console.log('[browser] Average-dq ablation and boundary workflow passed.')

  await page.getByTestId('study-select-port').click()
  await page.getByTestId('average-dq-port-identification-run').click()
  await page.getByTestId('average-dq-port-identification-results').waitFor({ timeout: 45000 })
  const portIdentificationSummary = await page.getByTestId('average-dq-port-identification-summary').innerText()
  for (const evidence of ['三频点判定\n全部通过', '最大幅值误差\n0.0171%', '最大相位误差\n0.0231°']) {
    if (!portIdentificationSummary.includes(evidence)) {
      throw new Error(`Average-dq port-identification summary is missing ${evidence}: ${portIdentificationSummary}`)
    }
  }
  for (const frequency of ['0.2', '2', '20']) {
    await page.getByTestId(`average-dq-port-identification-row-${frequency}`).waitFor({ timeout: 15000 })
  }
  const portBoundary = await page.getByTestId('average-dq-port-identification-boundary').innerText()
  for (const evidence of ['不确认真实硬件', '开端口矩阵并非渐近稳定', '不评价论文稳定性充分条件']) {
    if (!portBoundary.includes(evidence)) {
      throw new Error(`Average-dq port-identification boundary is missing ${evidence}.`)
    }
  }
  const portDownloadPromise = page.waitForEvent('download')
  await page.getByTestId('average-dq-port-identification-export').click()
  const portDownload = await portDownloadPromise
  if (!portDownload.suggestedFilename().endsWith('.json')) {
    throw new Error('Average-dq port-identification JSON export failed.')
  }
  const portReportPromise = page.waitForEvent('popup')
  await page.getByTestId('average-dq-port-identification-report').click()
  const portReport = await portReportPromise
  await portReport.waitForFunction(
    () => document.body?.innerText.includes('平均值 dq 三频点端口正弦辨识报告'),
    null,
    { timeout: 45000 },
  )
  const portReportText = await portReport.locator('body').innerText()
  for (const evidence of ['Y=I·V⁻¹', '不评价论文稳定性充分条件', '未完成硬件、硬件在环或可信 EMT 确认']) {
    if (!portReportText.includes(evidence)) {
      throw new Error(`Average-dq port-identification report is missing ${evidence}.`)
    }
  }
  await portReport.close()
  console.log('[browser] Average-dq port-identification workflow passed.')

  if (await page.getByTestId('mathworks-external-evidence-results').count() !== 0) {
    throw new Error('MathWorks evidence was unexpectedly loaded before its task was run.')
  }
  await page.getByTestId('study-select-sienna').click()
  await page.getByTestId('sienna-test08-audit-run').click()
  await page.getByTestId('sienna-test08-audit-results').waitFor({ timeout: 30000 })
  const siennaSummary = await page.getByTestId('sienna-test08-audit-summary').innerText()
  for (const evidence of ['状态数\n19', '平衡点残差\n5.40e-11', '特征值最大误差 / s⁻¹\n1.55e-4', '冻结谱基频\n60 Hz']) {
    if (!siennaSummary.includes(evidence)) {
      throw new Error(`Sienna Test 08 audit summary is missing ${evidence}: ${siennaSummary}`)
    }
  }
  const commonLclSummary = await page.getByTestId('sienna-team-common-lcl-summary').innerText()
  for (const evidence of ['共有 LCL 状态\n6', '状态矩阵最大差 / s⁻¹\n9.09e-13', '输入矩阵最大差 / s⁻¹\n9.09e-13', '1% Xg 错配反例 / s⁻¹\n18.663']) {
    if (!commonLclSummary.includes(evidence)) {
      throw new Error(`Sienna-team common LCL summary is missing ${evidence}: ${commonLclSummary}`)
    }
  }
  const innerControlSummary = await page.getByTestId('sienna-team-inner-control-summary').innerText()
  for (const evidence of ['双 PI 状态换元\n通过', '参数对齐后补偿残差\n0.003', '完整内环同构\n否', '未闭合结构项\nRfif']) {
    if (!innerControlSummary.includes(evidence)) {
      throw new Error(`Sienna-team inner-control summary is missing ${evidence}: ${innerControlSummary}`)
    }
  }
  const commonInnerLoopSummary = await page.getByTestId('sienna-team-common-inner-loop-summary').innerText()
  for (const evidence of ['共有内环状态\n10', '双路径方程门\n通过', '最大匹配谱位移 / s⁻¹\n8.599', '两路径固定输入分类\n失稳 / 失稳']) {
    if (!commonInnerLoopSummary.includes(evidence)) {
      throw new Error(`Sienna-team common inner-loop summary is missing ${evidence}: ${commonInnerLoopSummary}`)
    }
  }
  const activeDampingSummary = await page.getByTestId('sienna-team-active-damping-summary').innerText()
  for (const evidence of ['共有有源阻尼状态\n2', '关闭 Rfif 路径 α 变化 / s⁻¹\n4.877', '加入 Rfif 路径 α 变化 / s⁻¹\n4.678', '“仅缺有源阻尼”假设\n不支持']) {
    if (!activeDampingSummary.includes(evidence)) {
      throw new Error(`Sienna-team active-damping summary is missing ${evidence}: ${activeDampingSummary}`)
    }
  }
  const modalFingerprintSummary = await page.getByTestId('sienna-team-modal-fingerprint-summary').innerText()
  for (const evidence of ['10状态命名支路频率\n103.86 Hz', '网侧滤波电流参与度\n65.4%', '局部实部灵敏度首项\nX2（滤波器）', '电气—控制相互作用假设\n有界支持']) {
    if (!modalFingerprintSummary.includes(evidence)) {
      throw new Error(`Sienna-team modal-fingerprint summary is missing ${evidence}: ${modalFingerprintSummary}`)
    }
  }
  const modalFingerprintTable = await page.getByTestId('sienna-team-modal-fingerprint-table').innerText()
  for (const evidence of ['10状态 · 关闭 Rfif', '103.861', '65.4%', '14.8%', 'X2（网侧滤波电抗）', '32.384', '12状态 · 加入 Rfif', '100.151']) {
    if (!modalFingerprintTable.includes(evidence)) {
      throw new Error(`Sienna-team modal-fingerprint table is missing ${evidence}: ${modalFingerprintTable}`)
    }
  }
  const commonOuterSummary = await page.getByTestId('sienna-team-common-outer-loop-summary').innerText()
  for (const evidence of ['共有外环中间模型\n13 状态', '电容端测量谱横坐标 / s⁻¹\n195.145', 'PCC 测量谱横坐标 / s⁻¹\n200.013', '混用功率端口反例 / s⁻¹\n500.0']) {
    if (!commonOuterSummary.includes(evidence)) {
      throw new Error(`Sienna-team common outer-loop summary is missing ${evidence}: ${commonOuterSummary}`)
    }
  }
  const commonOuterTable = await page.getByTestId('sienna-team-common-outer-loop-table').innerText()
  for (const evidence of ['滤波电容端', '3.382', '111.762', 'PCC', '3.403', '111.541', '失稳']) {
    if (!commonOuterTable.includes(evidence)) {
      throw new Error(`Sienna-team common outer-loop table is missing ${evidence}: ${commonOuterTable}`)
    }
  }
  const activePowerDelaySummary = await page.getByTestId('sienna-team-active-power-delay-summary').innerText()
  for (const evidence of ['共同延迟模型\n14 状态', '两种端口扫描点\n10', '低频支路位移更显著\n有界支持', '混用功率端口反例 / s⁻¹\n500.0']) {
    if (!activePowerDelaySummary.includes(evidence)) {
      throw new Error(`Sienna-team active-power-delay summary is missing ${evidence}: ${activePowerDelaySummary}`)
    }
  }
  const activePowerDelayTable = await page.getByTestId('sienna-team-active-power-delay-table').innerText()
  for (const evidence of ['滤波电容端', '0.010', '-2.555', '3.366', '195.107', 'PCC', '0.200', '2.027', '1.759', '200.035']) {
    if (!activePowerDelayTable.includes(evidence)) {
      throw new Error(`Sienna-team active-power-delay table is missing ${evidence}: ${activePowerDelayTable}`)
    }
  }
  const activePowerDelayBoundary = await page.getByTestId('sienna-team-active-power-delay-boundary').innerText()
  for (const evidence of ['0.025～0.05 s 之间穿越虚轴', '宽频支路在扫描起点已经失稳', '不是整机 Hopf 稳定裕度', '没有比较调制、PLL 或外部网络动态']) {
    if (!activePowerDelayBoundary.includes(evidence)) {
      throw new Error(`Sienna-team active-power-delay boundary is missing ${evidence}.`)
    }
  }
  const commonPllSummary = await page.getByTestId('sienna-team-common-pll-summary').innerText()
  for (const evidence of ['共同 PLL 中间模型\n18 状态', '方程门\n四组通过', '关闭阻尼负对照\n通过', '测量位置效应结论\n模态待定']) {
    if (!commonPllSummary.includes(evidence)) {
      throw new Error(`Sienna-team common PLL summary is missing ${evidence}: ${commonPllSummary}`)
    }
  }
  const commonPllTable = await page.getByTestId('sienna-team-common-pll-table').innerText()
  for (const evidence of ['滤波电容端', '开启（kd=400）', '-4.899', '0.743', '已追踪', 'PCC', '-3.717', '0.000', '待定（实轴过渡）', '失稳']) {
    if (!commonPllTable.includes(evidence)) {
      throw new Error(`Sienna-team common PLL table is missing ${evidence}: ${commonPllTable}`)
    }
  }
  const commonPllBoundary = await page.getByTestId('sienna-team-common-pll-boundary').innerText()
  for (const evidence of ['测量位置与 VSM—PLL 阻尼开关分开', '构成负对照', '自适应加密追踪', '模态待定', '不以端点最近根替代连续模态身份', '不是整机稳定裕度']) {
    if (!commonPllBoundary.includes(evidence)) {
      throw new Error(`Sienna-team common PLL boundary is missing ${evidence}.`)
    }
  }
  const modulationSummary = await page.getByTestId('sienna-team-modulation-delay-summary').innerText()
  for (const evidence of ['局部 dq 惯性环节方程门\n通过', '物理坐标换元误差 / s⁻¹', '错误混同反例 / s⁻¹\n381.5', 'Padé 阶次敏感性\n通过']) {
    if (!modulationSummary.includes(evidence)) {
      throw new Error(`Sienna-team modulation-delay summary is missing ${evidence}: ${modulationSummary}`)
    }
  }
  const delayTable = await page.getByTestId('sienna-team-delay-realization-table').innerText()
  for (const evidence of ['低频同步支路', '2.220', '宽频内环—LCL 支路', '95.577', '0.8573', '3.4217°']) {
    if (!delayTable.includes(evidence)) {
      throw new Error(`Sienna-team delay-realization table is missing ${evidence}: ${delayTable}`)
    }
  }
  const delayBoundary = await page.getByTestId('sienna-team-delay-realization-boundary').innerText()
  for (const evidence of ['局部 dq 分量的一阶惯性环节', '物理固定坐标系中的一阶惯性环节', '单位幅值的纯时延', '没有把 Padé 附加极点解释为物理模态', '不能把它直接写成“PWM 纯时延”']) {
    if (!delayBoundary.includes(evidence)) {
      throw new Error(`Sienna-team delay-realization boundary is missing ${evidence}.`)
    }
  }
  const lineSummary = await page.getByTestId('average-dq-external-line-summary').innerText()
  for (const evidence of ['动态线路端口重组\n通过', '固定线路 X/R\n15', '基准同步支路实部变化 / s⁻¹\n0.0109', '位移随 X 单调增大\n不支持']) {
    if (!lineSummary.includes(evidence)) {
      throw new Error(`Average-dq external-line summary is missing ${evidence}: ${lineSummary}`)
    }
  }
  const lineTable = await page.getByTestId('average-dq-external-line-table').innerText()
  for (const evidence of ['0.20', '-1.6406', '0.2265', '稳定 / 失稳', '6.892', '0.50', '模态待定']) {
    if (!lineTable.includes(evidence)) {
      throw new Error(`Average-dq external-line table is missing ${evidence}: ${lineTable}`)
    }
  }
  const lineBoundary = await page.getByTestId('average-dq-external-line-boundary').innerText()
  for (const evidence of ['设备16状态', '中间 α 值仅用于模态连续追踪', '事后诊断量', '不进入预注册 H2/H3', '特征值距离门', '不证明静态线路一般会高估 Hopf 稳定裕度']) {
    if (!lineBoundary.includes(evidence)) {
      throw new Error(`Average-dq external-line boundary is missing ${evidence}.`)
    }
  }
  const runReadinessSummary = await page.getByTestId('sienna-test08-run-readiness-summary').innerText()
  for (const evidence of ['上游固定基线\n可独立复跑', '原始整机逐根比较\n未就绪', '状态维数\n19 / 16', '未闭合研究门\n5', '静态网络中间层\n方程门通过', '加载静态网络中间算例\n方程门通过', '双路径矩阵差 / s⁻¹\n7.59e-7']) {
    if (!runReadinessSummary.includes(evidence)) {
      throw new Error(`Sienna Test 08 run-readiness summary is missing ${evidence}: ${runReadinessSummary}`)
    }
  }
  const runReadinessBoundary = await page.getByTestId('sienna-test08-run-readiness-boundary').innerText()
  for (const evidence of ['复跑上游固定基线', '验证团队模型', '系统基值到设备基值换算', '零状态静态两母线网络', '13状态加载中间算例', '存在右半平面特征根', '不作为稳定参照', '不能替代原始外部网络同构', '原始完整内环', '外部网络方程', '不具备逐根特征值比较的科学前提', '没有检测或安装 Julia']) {
    if (!runReadinessBoundary.includes(evidence)) {
      throw new Error(`Sienna Test 08 run-readiness boundary is missing ${evidence}.`)
    }
  }
  const siennaBoundary = await page.getByTestId('sienna-test08-audit-boundary').innerText()
  for (const evidence of ['六状态 LCL 层', 'η=Kᵢξ', '原始完整内环仍未同构', 'Rfif 电阻压降前馈', '10状态中间算例', '两状态有源阻尼', '仅缺有源阻尼即可改变分类', '不受支持', '不是对有源阻尼一般作用的否定', '约 100 Hz 命名支路', 'X2 是 LCL 网侧滤波电抗', '不构成唯一机理', '功率测量位置不同', '13状态中间算例', '约 3.4 Hz 低频支路', '结构差异而非参数误差', '14状态中间算例', '低频支路在 Tm=0.025～0.05 s 之间过零', '不是整机稳定裕度', '18状态共同 PLL 算例', 'PCC 低频支路发生实轴过渡', '模态待定', '仍不能逐根比较16状态与19状态整机特征值', '没有运行 Julia 或 PSCAD', '论文稳定性充分条件']) {
    if (!siennaBoundary.includes(evidence)) {
      throw new Error(`Sienna Test 08 boundary is missing ${evidence}.`)
    }
  }
  const siennaDownloadPromise = page.waitForEvent('download')
  await page.getByTestId('sienna-test08-audit-export').click()
  const siennaDownload = await siennaDownloadPromise
  if (siennaDownload.suggestedFilename() !== 'sienna-psid-test08-v0.16.2-python-transcription-v1.json') {
    throw new Error('Sienna Test 08 audit JSON export failed.')
  }
  console.log('[browser] Independent Sienna source audit passed.')

  await page.getByTestId('study-select-external').click()
  await page.getByTestId('mathworks-external-evidence-load').click()
  await page.getByTestId('mathworks-external-evidence-results').waitFor({ timeout: 15000 })
  const externalSummary = await page.getByTestId('mathworks-external-evidence-summary').innerText()
  for (const evidence of ['Stable / Stable / Unstable', '6 / 8', '[1.30675, 1.32150]', '[1.3215, 1.3510] · 目标未达成']) {
    if (!externalSummary.includes(evidence)) {
      throw new Error(`MathWorks external-evidence summary is missing ${evidence}: ${externalSummary}`)
    }
  }
  const externalBoundary = await page.getByTestId('mathworks-external-evidence-boundary').innerText()
  for (const evidence of ['供应商分类与项目跟踪门分列', '不把区间称为临界阻尼', '不评价论文稳定性充分条件']) {
    if (!externalBoundary.includes(evidence)) {
      throw new Error(`MathWorks external-evidence boundary is missing ${evidence}.`)
    }
  }
  await page.getByTestId('mathworks-team-comparison-results').waitFor({ timeout: 15000 })
  const comparisonSummary = await page.getByTestId('mathworks-team-comparison-summary').innerText()
  for (const evidence of ['固定对齐点\n8', '分类一致\n7 / 8', '分类不一致\n1', '定量过渡位置\n未复现']) {
    if (!comparisonSummary.includes(evidence)) {
      throw new Error(`MathWorks-team comparison summary is missing ${evidence}: ${comparisonSummary}`)
    }
  }
  for (const point of ['2.5-0.6', '2.5-1.056', '2.5-2', '2.5-4', '5-0.6', '5-1.056', '5-2', '5-4']) {
    await page.getByTestId(`mathworks-team-row-${point}`).waitFor({ timeout: 15000 })
  }
  const comparisonBoundary = await page.getByTestId('mathworks-team-comparison-boundary').innerText()
  for (const evidence of ['七点分类一致', '定量过渡位置未复现', '并非同一种证据', '不命名为预测误差']) {
    if (!comparisonBoundary.includes(evidence)) {
      throw new Error(`MathWorks-team comparison boundary is missing ${evidence}.`)
    }
  }
  const externalDownloadPromise = page.waitForEvent('download')
  await page.getByTestId('mathworks-team-comparison-export').click()
  const externalDownload = await externalDownloadPromise
  if (externalDownload.suggestedFilename() !== 'mathworks-team-aligned-eight-point-comparison-v1.json') {
    throw new Error('MathWorks-team comparison JSON export failed.')
  }
  await page.getByTestId('average-dq-aligned-step-results').waitFor({ timeout: 15000 })
  const nonlinearStepSummary = await page.getByTestId('average-dq-aligned-step-summary').innerText()
  for (const evidence of ['固定对照点\n3', '双求解器一致\n3 / 3', '原分歧点 D=1.056\n8 秒内收敛', 'D=0.6\n越出诊断范围']) {
    if (!nonlinearStepSummary.includes(evidence)) {
      throw new Error(`Aligned nonlinear-step summary is missing ${evidence}: ${nonlinearStepSummary}`)
    }
  }
  for (const damping of ['0.6', '1.056', '2']) {
    await page.getByTestId(`average-dq-aligned-step-row-${damping}`).waitFor({ timeout: 15000 })
  }
  const nonlinearStepBoundary = await page.getByTestId('average-dq-aligned-step-boundary').innerText()
  for (const evidence of ['不能归结为该团队模型', '不等同于物理失稳', '不是可信 EMT', '论文稳定性充分条件']) {
    if (!nonlinearStepBoundary.includes(evidence)) {
      throw new Error(`Aligned nonlinear-step boundary is missing ${evidence}.`)
    }
  }
  const nonlinearStepDownloadPromise = page.waitForEvent('download')
  await page.getByTestId('average-dq-aligned-step-export').click()
  const nonlinearStepDownload = await nonlinearStepDownloadPromise
  if (nonlinearStepDownload.suggestedFilename() !== 'average-dq-aligned-three-point-nonlinear-step-v1.json') {
    throw new Error('Aligned nonlinear-step JSON export failed.')
  }
  console.log('[browser] MathWorks evidence and aligned nonlinear step passed.')

  await analysisTab.click()
  await page.getByLabel('有功功率给定').fill('0.4')
  await page.getByRole('button', { name: /运行平均值 dq 分析/ }).click()
  await page.getByText('端口—线路重组误差').waitFor({ timeout: 30000 })
  const averageText = await page.locator('body').innerText()
  for (const evidence of ['参考稳定', '有功平衡残差', '硬件参数拟合', '未进行']) {
    if (!averageText.includes(evidence)) throw new Error(`Average-dq page is missing ${evidence}.`)
  }
  const averageDownloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /结果 JSON/ }).click()
  const averageDownload = await averageDownloadPromise
  if (!averageDownload.suggestedFilename().endsWith('.json')) {
    throw new Error('Average-dq JSON export failed.')
  }
  await page.locator('.parameter-sections details').filter({ hasText: '仿真设置' }).locator('summary').click()
  await page.getByLabel('初始相角扰动').fill('0.2')
  if (await page.getByRole('button', { name: /结果 JSON/ }).isEnabled()) {
    throw new Error('Average-dq result was not invalidated after changing the time-domain input.')
  }
  if (await page.getByRole('button', { name: /分析报告/ }).isEnabled()) {
    throw new Error('Average-dq report remained enabled for stale on-screen results.')
  }
  await page.getByRole('button', { name: /运行平均值 dq 分析/ }).click()
  await page.getByText('端口—线路重组误差').waitFor({ timeout: 30000 })
  const averageReportPromise = page.waitForEvent('popup')
  await page.getByRole('button', { name: /分析报告/ }).click()
  const averageReport = await averageReportPromise
  await averageReport.waitForFunction(() => document.body?.innerText.includes('不宣称完成工程模型确认'), null, { timeout: 30000 })
  const averageReportText = await averageReport.locator('body').innerText()
  if (!averageReportText.includes('0.4')) throw new Error('Average-dq report did not retain the edited active-power setpoint.')
  await averageReport.close()

  await studiesTab.click()
  await page.getByTestId('study-select-hierarchy').click()
  await page.getByRole('button', { name: /运行42点扫描/ }).click()
  await page.getByText('16状态—三状态 D–X 层级对照').waitFor({ timeout: 30000 })
  const hierarchyText = await page.locator('body').innerText()
  for (const evidence of ['扫描点数\n42', '两层分类不一致\n3', '不是论文小增益—小相位定理的反例']) {
    if (!hierarchyText.includes(evidence)) throw new Error(`Average-dq hierarchy scan is missing ${evidence}.`)
  }
  const hierarchyDownloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /导出层级扫描 JSON/ }).click()
  const hierarchyDownload = await hierarchyDownloadPromise
  if (!hierarchyDownload.suggestedFilename().endsWith('.json')) {
    throw new Error('Average-dq hierarchy JSON export failed.')
  }

  const resultFocus = page.getByRole('navigation', { name: '研究结果切换' })
  if (!(await resultFocus.innerText()).includes('6 / 6 项已有结果')) {
    throw new Error(`Average-dq study completion summary is incomplete: ${await resultFocus.innerText()}`)
  }
  await page.getByTestId('study-select-sienna').click()
  if (!(await page.getByTestId('sienna-test08-audit-results').isVisible())
      || await page.getByTestId('study-result-hierarchy').isVisible()) {
    throw new Error('Average-dq study focus did not isolate the Sienna result without recomputation.')
  }
  await page.getByTestId('study-select-hierarchy').click()
  if (!(await page.getByTestId('study-result-hierarchy').isVisible())
      || await page.getByTestId('sienna-test08-audit-results').isVisible()) {
    throw new Error('Average-dq study focus did not restore the hierarchy result without recomputation.')
  }

  await page.screenshot({ path: screenshotPath, fullPage: true })
  console.log('BROWSER_E2E_SMOKE_OK')
  console.log(`Screenshot: ${screenshotPath}`)
} finally {
  await browser.close()
}
