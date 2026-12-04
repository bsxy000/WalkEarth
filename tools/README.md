# WalkEarth 轨迹数据

## 香港郊野公园步道

本版收录香港渔护署公开图层中 157 条连续单线步道，涵盖长途径、郊游径、家乐径、自然径和无障碍路线。分段线路显示官方段数。每条保留官方路线 ID、名称、起终点、地区、类别、难度、标示长度与 WGS-84 坐标。GPX 和 KML 是同一条线路的两种下载格式。上游提供二维线要素，未提供实测海拔、时间戳和沿途设施。另有 10 条多段线暂不纳入，以免把互不相连的路段连接起来。

© 香港特别行政区政府（渔农自然护理署）。空间数据来自香港空间数据共享平台 CSDI。下载文件带有来源和条款链接。[数据集](https://data.gov.hk/en-data/dataset/hk-afcd-afcdlist-hikingtrailscp) · [使用条款](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC)

从[官方图层下载 WGS-84 GeoJSON](https://portal.csdi.gov.hk/server/rest/services/common/afcd_rcd_1665568199103_4360/MapServer/0/query?where=1%3D1&outFields=*&returnGeometry=true&outSR=4326&geometryPrecision=6&f=geojson)，保存为 `hiking-trails.geojson`，在项目根目录运行：

```sh
python tools/import_afcd.py hiking-trails.geojson
```

脚本生成 `assets/js/afcd-catalog.js`（目录元数据与预览点）以及 `assets/tracks/afcd/` 下的 GPX/KML。根入口只加载目录，完整航点在详情或地图需要时再读取对应 GPX，也可走路线 API。不要把完整航点数组写回首屏 JS。更新独立发布目录时，在仓库根目录运行 `python tools/publish-static.py`，由根目录 `index.html` 与 `assets/` 生成 `dist/`。原有程序生成的路线在界面中醒目标为非实测/模拟轨迹。

## KML / KMZ 转换工具

转换器输出的路线通过 `WE.data.addRoutes(extra)` 接入路线库，详情页所需字段会统一补齐。坐标或海拔缺失时保留为空。评分、热度、用时、难度和路面数据不会由文件大小或估算值生成；如需这些字段，请在 `heat.csv` 中显式提供。生成脚本只写入 `assets/js/routes-extra.js`，页面入口已预留加载位置。需要独立 `dist/` 快照时再运行 `python tools/publish-static.py`。路线详情支持 GPX、KML 与 GeoJSON 导出。

两步路页面可能要求登录或验证。请勿绕过站点验证或自动抓取。站点用户协议限制复制、分发和重新发布平台材料；仅导入你拥有或获得明确再使用/再发布授权的轨迹，并在发布前遵守来源和授权要求。本工具仅处理本地 KML / KMZ 文件，不访问两步路服务器。

## 第一步：下载 KML 文件

1. 准备你自己的 KML / KMZ 轨迹，或确认来源方允许你将轨迹复制到本项目并再发布。两步路页面若要求登录或验证，由账号持有人正常完成。
2. 对获准使用的轨迹，下载 **KML 格式（路径）**；本工具同时接受 KML 和 KMZ。
   - 两步路下载的文件默认后缀可能是 `.htm`，请手动改名为 `.kml`。
   - KMZ 格式也可以直接放进工具，会自动解压取其中的 KML。
3. 把下载的文件全部放进本目录的 `kml-input/` 文件夹。

## 第二步：（可选）提供热度与元数据

在 `kml-input/` 里新建一个 `heat.csv`（UTF-8 编码），按如下格式填写：

```csv
filename,name,city,province,heat,tags,desc,source_url,credit,duration,difficulty,source
track123.kml,武功山反穿,萍乡,江西,2380,"高山草甸,日出,露营",经典反穿线路...,https://example.com/track/123,作者及授权说明,9.5,hard,2bulu
```

- `filename`：文件名（必填，用于和 KML 匹配）
- `heat`：热度值（浏览量/收藏数），网站「热度最高」排序会用到
- 其余字段省略时用 KML 内的名称或默认值填充；如有授权要求，请填写来源链接和署名

> 不填 heat.csv 也能转换，未提供的热度、评分、用时与难度保持为空，不会从里程或爬升推算，也不会把来源默认写成两步路。

## 第三步：运行转换

在本目录打开命令行，执行：

```bash
python kml2routes.py
```

如果你的 KML 已经是 WGS-84 坐标（两步路 App 里可切换），加参数跳过转换：

```bash
python kml2routes.py --coord wgs84
```

运行后会输出 `kml-output/routes-extra.js`，并同步写入 `assets/js/routes-extra.js`，在终端列出每条线路的解析结果。

## 第四步：刷新网站

转换器会更新 `assets/js/routes-extra.js`。刷新网站后，新路线会出现在发现列表和工作台，路线详情可下载 GPX、KML 与 GeoJSON。若要刷新 `dist/`，再运行 `python tools/publish-static.py`。

## 第五步：部署到服务器

只要重新上传改动过的文件即可：

- `/var/www/walkearth/index.html`
- `/var/www/walkearth/assets/js/routes-extra.js`
- `/var/www/walkearth/assets/js/page-search.js`（已加入热度排序）
- `/var/www/walkearth/assets/js/core.js` 和 `page-my.js`（已加入 KML 导入支持）

## 坐标系说明

项目存储层统一 WGS-84，展示层（腾讯地图 GCJ-02）再做转换。
两步路默认导出 GCJ-02，工具会自动反解为 WGS-84，轨迹位置才不会偏移数百米。
