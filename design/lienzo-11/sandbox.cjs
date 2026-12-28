'use strict'
const {contextBridge,ipcRenderer}=require('electron')
if(process.isMainFrame){
  const api={}
  for(const name of ['networks','shareQR','qrStatus','revokeQR','recover','backup','clearBackup','clients','models','choose','disconnect','send','projects','create','versions','save','open']){
    api[name]=async(...args)=>{
      const response=await ipcRenderer.invoke('lienzo11:call',name,args)
      if(!response.ok)throw Error(response.error)
      return response.value
    }
  }
  contextBridge.exposeInMainWorld('lienzo11',Object.freeze(api))
}
