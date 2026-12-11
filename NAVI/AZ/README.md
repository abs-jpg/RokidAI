# 最后几米

每次打开应用，眼镜会请求新的高精度 GPS 定位。误差小于 15 米后，应用读取当前位置附近的 OpenStreetMap 数据，并从加载界面过渡到透视地图。步行超出当前查询区域时会重新拉取附近地图。地图不可用时，可以说「重新定位」重试，或说「进入演示」查看内置的北京东单地图。

建筑线框沿地图多边形挤出，保留地图中的转角和内院。地图有高度或层数时用对应数据，缺失时采用估算高度。有名称的建筑显示地点牌。公交站、地铁站和出入口按地图坐标显示，地图记录了站台边线或范围时也会画出轮廓。地图缺少名称的出入口只显示已有编号或通用标记。有明确公共交通关系时，出入口可使用所属站名。

应用通过 AIUI 的 AbsoluteOrientationSensor 读取眼镜姿态，按转头、抬低头和侧倾更新视野。投影用 30° 作为初始水平视野参数，需通过实机核对投影和方向。GPS、磁航向和公开地图分别存在误差。透视地图和绿线基于地理坐标与步道图，现场级的地面贴合还需要定位和空间标定。

说「乐奇」，等底部出现「正在识别」，再说地点名或指令。选择地图中有步道连接的地点会显示绿色步行线。同名站点优先选择离当前位置最近的位置。可用镜腿或语音打开「教程」。演示可以试说「去东单路口北」，再说「前进」模拟步行。「校准朝向」需要先选地点、面向该地点再说指令。

## 地图数据和运行要求

- 现场地图通过 `mapData.js` 的 VK Maps Overpass HTTPS 接口读取，查询发送取整后的附近区域边界。眼镜的 Wi-Fi 或手机联网代理需要能够访问 `maps.vk.com`。发布到 AIUI 商店前，在开发者控制台配置地图请求域名。公开接口的延迟和覆盖受服务及当地地图数据影响。
- 北京东单演示来自真实地图快照，离线可用。建筑、道路、站点数据均来自 OpenStreetMap，依 ODbL 1.0 授权。 [OpenStreetMap 署名和许可](https://www.openstreetmap.org/copyright)
- 语音和拍招牌依赖相应的麦克风、相机权限及 Rokid 服务。拍招牌由用户主动触发。
- 工程面向支持定位、姿态传感器和 Canvas 的 AIUI 0.20.0 及以上运行时。 [Rokid 姿态接口](https://open.rokid.com/aiui/api/device/absolute-orientation-sensor?lang=en-US&version=latest) · [Rokid 联网说明](https://open.rokid.com/aiui/guide/basic/network/usage?lang=en-US&version=latest)

## 导入和打包

在 AIUI Studio 选择「从本地文件夹导入」，选中 `NAVI/AZ` 工程根目录。安装 Rokid AIX CLI 后，可运行以下命令。

```powershell
npm.cmd run check
npm.cmd run preview
npm.cmd run pack
```
