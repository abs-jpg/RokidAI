import { withDeadline } from './deadline.js'

export function readStorage(storage, key, { allowSync = true } = {}) {
  const reading = new Promise((resolve, reject) => {
    const readSync = () => {
      try { resolve(storage.getStorageSync(key)) } catch (error) { reject(error) }
    }
    const fail = error => {
      if (allowSync) readSync()
      else if (/not found|does not exist|no such key|不存在|未找到/i.test(error?.errMsg || error?.message || '')) resolve(undefined)
      else reject(error || new Error('读取本机记录失败'))
    }
    if (typeof storage.getStorage === 'function') {
      storage.getStorage({ key, success: result => resolve(result.data), fail })
    } else if (allowSync) readSync()
    else reject(new Error('异步读取本机记录不可用'))
  })
  return withDeadline(reading, 5000, '读取本机记录超时')
}

export function writeStorage(storage, key, data, { allowSync = true } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof storage.setStorage === 'function') storage.setStorage({ key, data, success: resolve, fail: reject })
    else if (allowSync) {
      storage.setStorageSync(key, data)
      resolve()
    } else reject(new Error('异步保存本机记录不可用'))
  })
}
