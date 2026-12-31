import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron,expect,test,type ElectronApplication } from '@playwright/test';
import { openForgeAdvanced } from './helpers/routes.ts';

test('Inicio conserva el paso y Ayuda abre solo la guía del producto activo',async ({},info)=>{
  const root = await mkdtemp(join(tmpdir(),'arconte-guias-'));
  let desktop:ElectronApplication|undefined;
  try {
    const executablePath=process.env.ARCONTE_E2E_EXECUTABLE;
    desktop=await _electron.launch({executablePath,args:executablePath?[]:['.'],
      env:{...process.env,ARCONTE_DATA_DIR:root,ARCONTE_CODEX_MEMORY_ROOT:'none',ARCONTE_CLAUDE_MEMORY_ROOT:'none'}});
    const page=await desktop.firstWindow();
    await page.getByRole('button', { name: 'Inicio', exact: true }).click();
    const by=(id:string)=>page.getByTestId(id);
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    await page.setViewportSize({width:1280,height:820});
    await button('Anotar una tarea').click();
    await expect(page.locator('#task-title')).toBeFocused();
    await page.locator('#task-title').fill('Conservar borrador');
    await by('return-to-origin').click();
    await expect(button('Anotar una tarea')).toBeFocused();
    await expect(page.locator('#task-title')).toHaveValue('Conservar borrador');
    await button('Siguiente paso').click();
    await page.reload();
    await expect(by('nav-direct-chat')).toHaveAttribute('aria-current','page');
    await button('Inicio').click();
    await expect(page.getByText('Paso 2 de 6')).toBeVisible();
    await button('Cerrar guía').click();
    for (const product of ['lienzo','forge']) {
      await by('nav-'+product).click();
      // La guía por pasos de LIENZO es la de 1.0. En 1.1, Ayuda abre la de su estudio.
      if(product==='lienzo')await by('lienzo-version').click();
      else await openForgeAdvanced(page);
      const guide=by('guide-'+product);
      await guide.getByTestId('guide-skip').click();
      await expect(guide).toBeHidden();
    }
    await page.reload();
    for(const product of ['lienzo','forge']){
      await by('nav-'+product).click();
      const guide=by('guide-'+product);
      await expect(guide).toBeHidden();
      await by('contextual-help-toggle').click();
      await by('help-product-guide').click();
      await expect(guide.locator('[data-guide-title]')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(guide.getByTestId('guide-resume')).toBeFocused();
      await guide.getByTestId('guide-resume').click();
      await expect(guide.getByTestId('guide-next')).toBeVisible();
      await guide.getByTestId('guide-pause').click();
    }
    const permissions = button('Permisos en Configuración');
    await permissions.click();
    await by('return-to-origin').click();
    await expect(permissions).toBeFocused();
    await expect(by('guide-forge')).toBeVisible();
    await expect(permissions).toBeFocused();
    const saved=await page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('arconte.guide.')));
    expect(saved.length).toBe(2);
    for(const [,raw] of saved)expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['state','step']);
    await button('Inicio').click();
    await expect(button('Ver recorrido de bienvenida')).toBeVisible();
    for(const width of [1440,1024,720,640]){
      await page.setViewportSize({width,height:800});
      for(const id of ['nav-lienzo','nav-forge']){
        await expect(by(id)).toBeInViewport();
        expect(await by(id).evaluate(el=>!!el.compareDocumentPosition(el.parentElement!.querySelector('.sidebar-history')!) &&
          !!(el.compareDocumentPosition(el.parentElement!.querySelector('.sidebar-history')!) & Node.DOCUMENT_POSITION_PRECEDING))).toBe(true);
      }
      const a=await by('nav-lienzo').boundingBox(), b=await by('nav-forge').boundingBox();
      expect(a!.y+a!.height<=b!.y+1 || a!.x+a!.width<=b!.x+1).toBeTruthy();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    }
    await page.screenshot({path:info.outputPath('nav-products.png')});
  } finally {await desktop?.close();await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});}
});
