// Optional UI checks: requires Playwright and a local Chrome/Chromium executable.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
(async()=>{
  const root=path.resolve(__dirname,'..'),data=JSON.parse(fs.readFileSync(path.join(root,'evidence/project.json'),'utf8'));
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu']});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
    await page.goto(pathToFileURL(path.join(root,'viewer/index.html')).href);
    assert.equal(await page.locator('#error').isVisible(),false);
    assert.equal(await page.locator('#presentation').isVisible(),true);
    await page.click('#show-explorer');
    assert.match(await page.locator('#expansion-summary').innerText(),/6 distinct table orders shown · 10 logged decisions/);
    const branch = code => page.locator(`#branch-graph button[data-path="${code}"]`);
    await page.click('#lesson-start');
    assert.match(await page.locator('#lesson-title').innerText(),/Start with region/);
    assert.equal(await branch('0').getAttribute('aria-pressed'),'true');
    for (const code of ['02','04','20','03','046']) {
      await page.click('#lesson-next');
      assert.equal(await branch(code).getAttribute('aria-pressed'),'true');
    }
    await page.click('#lesson-back');
    assert.equal(await branch('03').getAttribute('aria-pressed'),'true');
    await page.click('#lesson-next');
    await page.click('#lesson-next');
    assert.equal(await page.locator('#lesson-start').isVisible(),true);
    await page.click('#prev');
    await page.click('#replay-toggle');
    assert.match(await page.locator('#replay-counter').innerText(),/Decision 1 of 10 · New 02/);
    await page.click('#replay-next');
    assert.match(await page.locator('#replay-counter').innerText(),/Decision 2 of 10 · Update 04/);
    assert.equal(await branch('04').getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('#branch-inspector .cost-comparison').innerText(),/Cost 56.*Cost 67/s);
    await page.click('#replay-play');
    await page.waitForFunction(()=>document.getElementById('replay-counter').textContent.includes('New 05'));
    await page.click('#replay-play');
    await page.locator('#replay-position').fill('10');
    assert.equal(await page.locator('#replay-next').isDisabled(),true);
    await page.selectOption('#prefix-filter','0');
    assert.match(await page.locator('#replay-counter').innerText(),/Decision 1 of 3 · New 02/);
    await page.selectOption('#prefix-filter','all');
    await page.click('#replay-toggle');
    assert.equal(await page.locator('#branch-graph .branch-order').count(),6);
    assert.match(await branch('02').innerText(),/New.*Replaced by 04/s);
    assert.match(await branch('04').innerText(),/Update.*Retained/s);
    assert.equal(await branch('20').getAttribute('data-kind'),'Skip');
    await branch('03').click();
    assert.match(await page.locator('#branch-inspector').innerText(),/needs c earlier.*Inferred from wherePathSolver/s);
    await page.getByRole('button',{name:'Access codes',exact:true}).click();
    assert.match(await page.locator('#access-example').innerText(),/0 = Scan region \(r\).*2 = Scan nation \(n\)/);
    await page.locator('#access-dialog').getByRole('button',{name:'Close'}).click();
    await page.check('#include-used');
    assert.equal(await branch('00').getAttribute('data-kind'),'Ineligible');
    await page.uncheck('#include-used');
    await page.click('#prev');
    assert.match(await page.locator('#expansion-summary').innerText(),/3 distinct table orders shown/);
    assert.match(await page.locator('#branch-graph .branch-root').innerText(),/Empty starting path/);
    await page.click('#next');
    await page.click('#next');
    assert.equal(await page.locator('#branch-graph .branch-root code').allTextContents().then(items=>items.join(',')),'04,26,05');
    assert.match(await branch('046').innerText(),/Update.*Retained/s);
    // Every graph event and survivor should reconcile with the recorded round.
    const mismatches = await page.evaluate(() => {
      const evidence = JSON.parse(document.getElementById('project-data').textContent);
      const failures = [];
      for (const run of evidence.runs) {
        for (const pass of run.trace.blocks[0].passes) {
          for (const round of pass.rounds) {
            const variants = expansionBranches(pass, round, startingPaths(pass, round), false)
              .flatMap(branch => branch.orders.flatMap(order => order.variants));
            const lines = variants.filter(item => item.source_line).map(item => item.source_line).sort();
            const expectedLines = round.events.map(event => event.source_line).sort();
            const survivors = variants.filter(item => item.survived).map(item => item.path).sort();
            const expectedSurvivors = round.retained.map(item => item.path).sort();
            if (String(lines) !== String(expectedLines) || String(survivors) !== String(expectedSurvivors)) {
              failures.push([run.id, pass.id, round.depth]);
            }
          }
        }
      }
      return failures;
    });
    assert.deepEqual(mismatches,[]);
    await page.selectOption('#search-view','retained');
    for(let i=0;i<data.runs.length;i++){
      const run=data.runs[i],block=run.trace.blocks[0];
      await page.selectOption('#run',String(i));
      assert.equal(await page.locator('#stat-limit').innerText(),String(block.path_limit));
      assert.equal(await page.locator('#join-graph rect').count(),block.table_count);
      assert.deepEqual((await page.locator('#join-graph [data-alias-label]').allTextContents()).sort(),run.graph.nodes.map(n=>n.id).sort());
      for(let p=0;p<block.passes.length;p++){
        await page.selectOption('#pass',String(p));
        for(let r=0;r<block.passes[p].rounds.length;r++){
          const round=block.passes[p].rounds[r];
          assert.equal(await page.locator('#stat-retained').innerText(),String(round.retained.length));
          assert.equal(await page.locator('#stat-events').innerText(),String(round.events.length));
          assert.equal(await page.locator('#events tr').count(),round.events.length);
          if(r<block.passes[p].rounds.length-1)await page.click('#next');
        }
        assert.equal(await page.locator('#next').isDisabled(),true);
        await page.locator('#retained-cards .retained-card').last().focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#detail-kind').innerText(),'Retained');
      }
    }
    await page.selectOption('#run','1');
    await page.selectOption('#search-view','decisions');
    await page.selectOption('#event-filter','Update');
    assert.equal(await page.locator('#events tr').count(),2);
    await page.locator('#events tr').first().click();
    assert.match(await page.locator('#detail').innerText(),/Replaces 02/);
    await page.selectOption('#event-filter','all');
    const figureDir=process.env.VIEWER_FIGURE_DIR||path.join(root,'output/figures');
    fs.mkdirSync(figureDir,{recursive:true});
    await page.screenshot({path:path.join(figureDir,'viewer_three_table.png'),fullPage:true});
    await page.locator('.detail-panel').screenshot({path:path.join(figureDir,'three_table_inspector.png')});
    await page.selectOption('#run','3');
    await page.selectOption('#pass','1');
    for(let i=0;i<7;i++)await page.click('#next');
    await page.screenshot({path:path.join(figureDir,'viewer_q8.png'),fullPage:true});
    const figurePage=await browser.newPage({viewport:{width:1440,height:1100},deviceScaleFactor:3});
    await figurePage.goto(pathToFileURL(path.join(root,'viewer/index.html')).href);
    await figurePage.click('#show-explorer');
    await figurePage.locator('#expansion-view').screenshot({path:path.join(figureDir,'three_table_expansion.png')});
    await figurePage.selectOption('#search-view','retained');
    await figurePage.click('#retained-history');
    const graphBox=await figurePage.locator('#search-graph').boundingBox();
    await figurePage.screenshot({path:path.join(figureDir,'three_table_paths.png'),clip:{x:graphBox.x,y:graphBox.y,width:385,height:200}});
    await figurePage.selectOption('#run','3');
    assert.equal(await figurePage.locator('#join-graph rect').count(),8);
    await figurePage.locator('#join-graph').screenshot({path:path.join(figureDir,'q8_join_graph.png')});
    await figurePage.close();
    await page.setViewportSize({width:390,height:844});
    await page.selectOption('#search-view','expansion');
    await page.selectOption('#prefix-filter','all');
    assert.equal(await page.locator('#branch-graph .branch-card[data-kind="Unlogged"]').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:path.join(figureDir,'viewer_mobile.png'),fullPage:true});
    await page.locator('#file').setInputFiles({name:'unsupported.json',mimeType:'application/json',buffer:Buffer.from('{"schema_version":99}')});
    await page.locator('#error').waitFor({state:'visible'});
    assert.match(await page.locator('#error').innerText(),/Unsupported evidence format/);
    const corrupt=JSON.parse(JSON.stringify(data));corrupt.runs[0].trace.blocks[0].solution.path='00';
    await page.locator('#file').setInputFiles({name:'corrupt.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(corrupt))});
    await page.waitForFunction(()=>document.getElementById('error').textContent.includes('Final solution disagrees'));
    await page.locator('#file').setInputFiles(path.join(root,'evidence/project.json'));
    await page.locator('#error').waitFor({state:'hidden'});
    assert.equal(await page.locator('#show-presentation').isVisible(),false);
    await page.goto(pathToFileURL(path.join(root,'viewer/template.html')).href);
    assert.equal(await page.locator('#template-notice a').isVisible(),true);
    await page.locator('#template-notice a').click();
    await page.setViewportSize({width:1440,height:1100});
    await page.click('#show-explorer');
    assert.equal(await page.locator('#lesson-start').isVisible(),true);
    await page.click('#open-prefix');
    assert.equal(await page.locator('#prefix-config').inputValue(),'baseline');
    assert.match(await branch('05').innerText(),/New.*Retained.*Cost 181/s);
    assert.match(await page.locator('#branch-inspector').innerText(),/Join-graph annotation.*no direct equality/s);
    await page.selectOption('#prefix-config','modified');
    assert.equal(await page.locator('#round-label').innerText(),'2 / 3 tables');
    assert.equal(await branch('05').getAttribute('data-kind'),'DisconnectedPrune');
    assert.equal(await branch('05').locator('.branch-cost').count(),0);
    assert.match(await page.locator('#branch-inspector').innerText(),/Rejected: no join predicate connects region and customer in this partial path\./);
    assert.match(await page.locator('#branch-inspector .raw').innerText(),/DisconnectedPrune 05 depth=2 prefix=0x1/);
    assert.match(await page.locator('#prefix-round').innerText(),/2 connectivity prunes · 8 cost evaluations · 2 retained/);
    await page.locator('#expansion-view').screenshot({path:path.join(figureDir,'viewer_prefix_prune.png')});
    assert.equal(await page.locator('#join-graph [data-alias="c"]').getAttribute('data-kind'),'DisconnectedPrune');
    await page.selectOption('#search-view','decisions');
    await page.selectOption('#event-filter','DisconnectedPrune');
    assert.equal(await page.locator('#events tr').count(),2);
    await page.getByRole('row',{name:'Inspect Connectivity prune path 05'}).click();
    assert.equal(await page.locator('#detail-kind').innerText(),'Connectivity prune');
    assert.equal(await page.locator('#detail .metric-row').count(),0);
    await page.selectOption('#search-view','retained');
    assert.equal(await page.locator('#retained-cards [data-retained-path="05"]').count(),0);
    assert.match(await page.locator('#final-order').innerText(),/r → n → c · cost 157 LogEst/);
    await page.click('#open-totals');
    assert.match(await page.locator('#prefix-metrics').innerText(),/Cost evaluations\s+20\s+15/);
    assert.match(await page.locator('#prefix-metrics').innerText(),/Preparation.*µs/s);
    await page.locator('#prefix-totals').getByRole('button',{name:'Close'}).click();
    await page.selectOption('#run',{label:'TPC-H Q8 · default · modified'});
    await page.selectOption('#pass','1');
    assert.equal(await page.locator('#stat-limit').innerText(),'18');
    assert.equal(await page.locator('#join-graph rect').count(),8);
    assert.match(await page.locator('#quick-comparison').innerText(),/Costed extensions\s+823 → 244/);
    assert.match(await page.locator('#final-order').innerText(),/n1 → region → supplier → n2/);
    await page.selectOption('#run',{label:'Fact table · selective dimensions · modified'});
    await page.click('#open-totals');
    assert.match(await page.locator('#prefix-metrics').innerText(),/Final estimated cost \(LogEst\)\s+60\s+140/);
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

    await page.goto(pathToFileURL(path.join(root,'viewer/index.html')).href+'#run=join3-modified&depth=2');
    assert.equal(await page.locator('#viewer-main').isVisible(),true);
    assert.equal(await branch('05').getAttribute('data-kind'),'DisconnectedPrune');

    await page.setViewportSize({width:1366,height:650});
    await page.selectOption('#search-view','expansion');
    await page.evaluate(()=>window.scrollTo(0,0));
    const corePanels = [
      '.toolbar','.stats','.graph-panel','.plan-panel','#prefix-comparison','.search-panel',
      '#inspector-panel','#branch-inspector .raw',
    ];
    for(const selector of corePanels){
      const box=await page.locator(selector).boundingBox();
      assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=1367&&box.y+box.height<=651,selector+' fits the laptop viewport');
    }
    const fitsViewport = () => page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth
      && document.documentElement.scrollHeight<=innerHeight+1);
    assert.equal(await fitsViewport(),true);
    await page.screenshot({path:path.join(figureDir,'trace_laptop_region.png')});
    await page.locator('#retained-shortcuts').getByRole('button',{name:/Inspect retained path 04,/}).click();
    assert.equal(await page.locator('#search-view').inputValue(),'retained');
    assert.match(await page.locator('#detail').innerText(),/Access-method path 04/);
    await page.selectOption('#search-view','expansion');
    await page.selectOption('#run',{label:'TPC-H Q8 · default · modified'});
    for(let i=0;i<4;i++)await page.click('#next');
    await page.selectOption('#prefix-filter','all');
    assert.equal(await fitsViewport(),true);
    const q8Comparison=await page.locator('#prefix-comparison').boundingBox();
    assert.ok(q8Comparison.y+q8Comparison.height<=650);
    assert.match(await page.locator('#branch-inspector summary').innerText(),/Access methods · 6 steps/);
    const q8Line=await page.locator('#branch-inspector .raw').boundingBox();
    assert.ok(q8Line.y+q8Line.height<=650);
    assert.ok(await page.locator('#branch-graph').evaluate(el=>{
      el.scrollTop=el.scrollHeight;
      const canScroll=el.scrollTop>0;
      el.scrollTop=0;
      return canScroll;
    }));
    await page.screenshot({path:path.join(figureDir,'trace_laptop_q8.png')});
    await page.setViewportSize({width:1280,height:640});
    assert.equal(await fitsViewport(),true);
    const compactLine=await page.locator('#branch-inspector .raw').boundingBox();
    assert.ok(compactLine.y+compactLine.height<=640);
    await page.getByRole('button',{name:'SQL & plan',exact:true}).click();
    assert.match(await page.locator('#eqp').innerText(),/SEARCH lineitem/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#plan-dialog').isVisible(),false);

    await page.selectOption('#run','3');
    await page.selectOption('#pass','0');
    for(let i=0;i<5;i++)await page.click('#next');
    await page.selectOption('#search-view','retained');
    const q8Cards=page.locator('#retained-cards .retained-card');
    assert.equal(await q8Cards.count(),18);
    assert.equal(await page.locator('.retained-shortcuts').isVisible(),false);
    assert.match(await page.locator('#retained-summary').innerText(),/Round 6 of 8 · 18 retained/);
    const lastPath=await q8Cards.last().boundingBox();
    const cardsPanel=await page.locator('#retained-cards').boundingBox();
    assert.ok(lastPath.y+lastPath.height<=cardsPanel.y+cardsPanel.height);
    assert.equal(await page.locator('#retained-cards').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    const pathCode=await q8Cards.nth(4).getAttribute('data-retained-path');
    await q8Cards.nth(4).click();
    assert.equal(await page.locator('#retained-lineage li').count(),6);
    assert.equal(await page.locator('#retained-lineage li code').last().innerText(),pathCode);
    assert.match(await page.locator('#detail>code').innerText(),new RegExp(pathCode+'$'));
    await page.screenshot({path:path.join(figureDir,'q8_retained_this_round.png')});
    await page.click('#retained-history');
    assert.equal(await page.locator('.retained-shortcuts').isVisible(),true);
    assert.equal(await page.locator('#search-graph .history-lane').count(),6);
    assert.equal(await page.locator('#search-graph .history-edge[data-lineage]').count(),5);
    assert.equal(await page.locator('#search-graph [aria-pressed="true"]').getAttribute('data-retained-path'),pathCode);
    assert.equal(await page.locator('#search-graph .history-edge:not([data-lineage])').first().isVisible(),false);

    const nativeFullscreen=await page.evaluate(()=>document.fullscreenEnabled);
    await page.getByRole('button',{name:'Full screen',exact:true}).click();
    await page.getByRole('button',{name:'Exit full screen',exact:true}).waitFor();
    if(nativeFullscreen) assert.equal(await page.evaluate(()=>document.fullscreenElement?.id),'viewer-main');
    assert.equal(await page.locator('.explorer-overview').isVisible(),false);
    assert.equal(await page.locator('#inspector-panel').isVisible(),true);
    assert.equal(await page.locator('#search-graph [aria-pressed="true"]').getAttribute('data-retained-path'),pathCode);
    await page.screenshot({path:path.join(figureDir,'q8_retained_fullscreen.png')});
    const currentScroll=await page.locator('#retained-history-scroll').evaluate(el=>el.scrollLeft);
    await page.click('#history-earlier');
    assert.ok(await page.locator('#retained-history-scroll').evaluate(el=>el.scrollLeft)<currentScroll);
    await page.click('#history-later');
    await page.click('#next');
    assert.match(await page.locator('#retained-summary').innerText(),/Round 7 of 8/);
    await page.getByRole('button',{name:'Access codes',exact:true}).click();
    await page.locator('#access-dialog').getByRole('button',{name:'Close'}).click();
    await page.getByRole('button',{name:'Exit full screen',exact:true}).click();
    await page.getByRole('button',{name:'Full screen',exact:true}).waitFor();
    assert.equal(await page.locator('.explorer-overview').isVisible(),true);
    assert.equal(await page.locator('#round-label').innerText(),'7 / 8 tables');

    await page.evaluate(()=>Object.defineProperty(document,'fullscreenEnabled',{value:false,configurable:true}));
    await page.click('#search-fullscreen');
    assert.equal(await page.evaluate(()=>document.fullscreenElement),null);
    assert.equal(await page.locator('#viewer-main.viewer-fullscreen').isVisible(),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#viewer-main.viewer-fullscreen').count(),0);
    assert.equal(await page.locator('#search-fullscreen').innerText(),'Full screen');
    await page.evaluate(()=>delete document.fullscreenEnabled);

    const demoPage=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    demoPage.on('pageerror',e=>errors.push(e.message));
    demoPage.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
    await demoPage.clock.install();
    await demoPage.goto(pathToFileURL(path.join(root,'viewer/index.html')).href);
    const scene = () => demoPage.locator('#scene-title').innerText();
    assert.match(await scene(),/Which tables join directly/);
    assert.equal(await demoPage.locator('#viewer-main').isVisible(),false);
    await demoPage.screenshot({path:path.join(figureDir,'presentation_intro.png')});
    await demoPage.click('#presentation-run');
    assert.equal(await demoPage.locator('#presentation-run').innerText(),'Pause');
    await demoPage.clock.runFor(10050);
    assert.match(await scene(),/keeps a disconnected pair/);
    await demoPage.click('#presentation-run');
    await demoPage.clock.runFor(15000);
    assert.match(await scene(),/keeps a disconnected pair/);
    assert.equal(await demoPage.locator('#presentation-run').innerText(),'Resume');
    await demoPage.click('#presentation-run');
    await demoPage.clock.runFor(12050);
    assert.match(await scene(),/Require a connection/);
    const prune = demoPage.locator('#scene-graphic .scene-path.tone-pruned');
    assert.match(await prune.innerText(),/05.*Pruned before costing/s);
    await demoPage.screenshot({path:path.join(figureDir,'presentation_prune.png')});
    await demoPage.click('#presentation-evidence');
    assert.equal(await demoPage.locator('#prefix-config').inputValue(),'modified');
    assert.match(await demoPage.locator('#branch-inspector').innerText(),/Rejected: no join predicate connects region and customer/);
    await demoPage.click('#show-presentation');
    assert.equal(await demoPage.locator('#presentation-run').innerText(),'Resume');
    await demoPage.click('#presentation-run');
    await demoPage.clock.runFor(13050);
    assert.match(await scene(),/same Q8 plan/);
    assert.match(await demoPage.locator('#scene-graphic').innerText(),/Original\s+823\s+Modified\s+244/s);
    assert.match(await demoPage.locator('#scene-graphic').innerText(),/31\.46 → 22\.43 µs/);
    await demoPage.screenshot({path:path.join(figureDir,'presentation_q8.png')});
    await demoPage.clock.runFor(25050);
    assert.match(await scene(),/disconnected prefix can be faster/);
    assert.match(await demoPage.locator('#scene-graphic').innerText(),/3\.99 → 40\.26 µs/);
    assert.equal(await demoPage.locator('#presentation-run').innerText(),'Run again');
    await demoPage.click('#presentation-run');
    assert.match(await scene(),/Which tables join directly/);
    await demoPage.click('#presentation-run');
    await demoPage.setViewportSize({width:390,height:844});
    await demoPage.getByRole('button',{name:'One rule',exact:true}).click();
    assert.equal(await demoPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await demoPage.screenshot({path:path.join(figureDir,'presentation_mobile.png'),fullPage:true});
    await demoPage.close();

    const guidePage=await browser.newPage({viewport:{width:1440,height:900}});
    guidePage.on('pageerror',e=>errors.push(e.message));
    guidePage.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
    await guidePage.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{
        writeText:async command=>{window.copiedCommand=command;},
      }});
    });
    await guidePage.goto(pathToFileURL(path.join(root,'viewer/index.html')).href+'#view=compare');
    const lanes=guidePage.locator('#compare-lanes');
    assert.match(await lanes.innerText(),/05\s+r → c · Cost 181/);
    assert.match(await lanes.innerText(),/PostgreSQL[\s\S]+Apache Calcite/);
    await guidePage.screenshot({path:path.join(figureDir,'compare_optimizers.png')});
    await guidePage.locator('#compare-build').selectOption('modified');
    assert.match(await lanes.innerText(),/05\s+r → c · Pruned before costing/);
    await guidePage.locator('#compare-stages [data-depth="3"]').click();
    assert.match(await lanes.innerText(),/046\s+r → n → c · Cost 157/);
    await guidePage.locator('#compare-stages [data-depth="2"]').click();
    await guidePage.click('#compare-evidence');
    assert.equal(await guidePage.locator('#prefix-config').inputValue(),'modified');
    assert.match(await guidePage.locator('#branch-inspector').innerText(),/no join predicate connects region and customer/);
    await guidePage.click('#show-compare');
    await guidePage.click('#compare-terminal');
    const command=guidePage.locator('#terminal-command');
    assert.match(await command.textContent(),/Run this command from the repository root/);
    assert.equal((await command.textContent()).includes(root),false);
    assert.match(await command.textContent(),/join3-\$config\.commands\.txt/);
    await guidePage.click('#copy-terminal');
    assert.equal(await guidePage.evaluate(()=>window.copiedCommand),await command.textContent());
    assert.match(await guidePage.locator('#terminal-copy-status').innerText(),/Copied/);
    await guidePage.locator('#terminal-output summary').click();
    assert.match(await guidePage.locator('#terminal-output-text').innerText(),/DisconnectedPrune 05/);
    await guidePage.screenshot({path:path.join(figureDir,'live_terminal.png')});
    await guidePage.locator('#terminal-steps [data-step="gdb"]').click();
    assert.equal(await guidePage.locator('#terminal-output').getAttribute('open'),null);
    await guidePage.locator('#terminal-output summary').click();
    assert.match(await guidePage.locator('#terminal-output-text').innerText(),/intersection=0x0 prereq=0x0/);
    await guidePage.locator('#terminal-steps [data-step="q8"]').click();
    await guidePage.locator('#terminal-output summary').click();
    assert.match(await guidePage.locator('#terminal-output-text').innerText(),/Cost evaluations: 823[\s\S]+Cost evaluations: 244/);
    await guidePage.evaluate(()=>{
      navigator.clipboard.writeText=async()=>{throw Error('Clipboard unavailable');};
      document.execCommand=()=>false;
    });
    await guidePage.click('#copy-terminal');
    assert.match(await guidePage.locator('#terminal-copy-status').innerText(),/Press Ctrl\+C/);
    assert.equal(await guidePage.evaluate(()=>window.getSelection().toString()),await command.textContent());
    await guidePage.setViewportSize({width:390,height:844});
    assert.equal(await guidePage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await guidePage.click('#show-compare');
    assert.equal(await guidePage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await guidePage.close();
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    console.log('Viewer passed presentation playback, optimizer comparison, terminal commands, and offline trace explorer checks.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
