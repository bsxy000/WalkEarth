# WalkEarth 路线库与详情头图

## 架构

从 Netcatty 截图看，当前部署是 Debian 源站，`/var/www/walkearth` 中是旧版静态站点。仓库的 Nginx 示例引用了 Cloudflare 源站证书。据此按“Cloudflare 代理 + Debian 源站”设计，线上代理、TLS 和 R2 开通情况留待部署前核实。

| 层 | 部署和职责 |
| --- | --- |
| Cloudflare | 代理站点域名并分发静态资源。核实源站证书与域名匹配后使用 Full (strict)。 |
| Debian + Nginx | 从发布目录提供 `dist`，并把同域 `/api/` 反代到仅监听本机的 FastAPI。 |
| FastAPI | 实现路线查询、媒体管理和导入任务，复用已有 Python GPX/KML 解析和坐标转换逻辑。 |
| PostgreSQL + PostGIS | 存路线、轨迹版本、审核状态、图片关系与空间索引。截图显示内存约 0.9 GB，实施前复核实际配额。若属实，生产优先采用独立或托管 PostgreSQL，应用通过受限网络与 TLS 连接。 |
| Cloudflare R2 | 独立公开桶保存已发布衍生图和允许公开分发的轨迹文件，通过 `media.<站点域名>` 访问。私有桶保存待审核照片、原始文件和私有轨迹，可另设隔离的备份位置。 |

Workers + D1 + R2 可作为轻量纯 Cloudflare 方案。若产品长期只做关键词和地区查询，可以采用这条路线。本项目规划附近路线、地图范围筛选和地标校验，优先保留 PostgreSQL/PostGIS，并让 Python 导入逻辑与 API 共用。首期以单应用和单数据库为主，图片处理在独立的批处理任务中执行。

公开图片对象键示例 `images/<asset_id>/<content_hash>/banner-1280.webp`。桶名及对象键存入数据库，API 根据环境配置生成访问 URL。相同照片只需保存一份，路线关联独立维护。私有文件由 API 鉴权后通过短时签名地址读取，签名使用 R2 的 S3 API 端点。公开版本化图片使用长期缓存。路线 JSON 先使用 ETag，若需要边缘缓存，再为公开匿名 GET 配置精确规则。后台及私有接口返回 `Cache-Control: private, no-store`。撤下图片时移除发布关联、删除不再被其他已发布路线引用的公开对象，并清理对应 CDN 缓存。

参考 [R2 自定义域名](https://developers.cloudflare.com/r2/buckets/public-buckets/)、[R2 短时签名 URL](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)、[Cloudflare 默认缓存行为](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)和 [D1 限制](https://developers.cloudflare.com/d1/platform/limits/)。

## 数据模型

| 表 | 用途与关键字段 |
| --- | --- |
| `wg_route` | `id`、稳定 `public_id`、`source`、`source_route_id`、名称与别名、地区、距离、爬升、耗时、难度、来源链接、公开状态 |
| `wg_route_track` | `route_id`、`version`、原始坐标系、原始文件对象键、`sha256`、点数、完整轨迹对象键、WGS-84 简化几何 `MultiLineString(4326)` |
| `wg_media_asset` | 私有原图 `object_key`、`sha256`、作者、来源页、许可证及其链接、修改说明、审核状态 |
| `wg_media_variant` | `media_asset_id`、用途、格式、宽高、字节数、发布桶和对象键。唯一键为 `(media_asset_id, purpose, width, format)` |
| `wg_route_media` | `route_id`、`media_asset_id`、`sort_order`、场景说明、替代文本、`location_match`、Banner 发布状态 |

保留原始轨迹分段及源文件提供的海拔和时间，统一用 WGS-84 发布坐标。完整轨迹、简化预览和原始文件可独立读取。未知爬升与耗时保留 `null`。图片和路线用稳定 ID 关联，允许一条路线多张图，也允许共享同一个真实地标的路线引用同一资产。`location_match` 区分沿途、起终点和附近景观，附近景观必须明确标注。

约束包括 `public_id` 唯一、`(source, source_route_id)` 唯一、`(route_id, version)` 唯一、`(route_id, media_asset_id)` 唯一。媒体按 `(route_id, publish_status, sort_order, id)` 查询，路线列表按发布状态、地区及排序字段建立索引和稳定游标。需支持地图视野筛选或附近路线时，用 GiST 索引及对应的 PostGIS 空间谓词。

## API

| 接口 | 返回或操作 |
| --- | --- |
| `GET /api/v1/routes` | 支持关键词、地区、难度等筛选和游标分页，返回摘要、封面缩略图及可选地图预览 |
| `GET /api/v1/routes/{id}` | 返回路线信息、来源、轨迹及下载地址和已发布的 `bannerPhotos[]` |
| `GET /api/v1/routes/{id}/track?detail=preview` | 返回简化 GeoJSON，`detail=full` 按需返回完整 GeoJSON |
| `GET /api/v1/routes/{id}/downloads/{format}` | 提供 GPX、KML 或 GeoJSON 下载 |
| `POST /api/v1/admin/routes/{id}/media` | 管理员登记授权图片、绑定路线并提交审核，审核后通过管理接口发布、排序或下架 |

每个 `bannerPhotos[]` 项包含 `id`、响应式图片 URL 和尺寸、`alt`、`caption`、`locationMatch`、`author`、`sourceUrl`、`licenseUrl` 和修改说明。公开接口只查询已发布内容，私有导入不进入公共路线库。公开详情可用 ETag 缓存，媒体上下架或排序变更时更新版本。

以 `GET /api/v1/routes/hk-cty_1` 为例，返回已发布图库后，浏览器按顺序取 `bannerPhotos[i].variants` 中的公开地址。以下是接口契约示例，`example.com` 和图片地址均为占位值。

```json
{
  "id": "hk-cty_1",
  "name": "大潭郊遊徑",
  "trackUrl": "/api/v1/routes/hk-cty_1/track?detail=preview",
  "bannerPhotos": [
    {
      "id": "tai-tam-reservoir-park",
      "alt": "黄泥涌水塘公园景观",
      "caption": "起终点景观 · 黄泥涌水塘公园",
      "locationMatch": "trailhead",
      "author": "Minghong",
      "sourceUrl": "https://commons.wikimedia.org/wiki/File:Wong_Nai_Chung_Reservoir_Park_2.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
      "changes": "已缩放并转换为 WebP",
      "variants": [{"width": 1280, "height": 960, "url": "https://media.example.com/images/asset-01/hash/banner-1280.webp"}]
    }
  ]
}
```

## 图片采集和显示

后台按路线名、繁简体、英文别名及地标搜索候选图，可结合坐标筛选。编辑检查路线关联和具体文件的转载授权，批准后保存原图及适合桌面与手机的压缩变体。详情访问只读已发布图库。首张图片优先加载，后续图片延迟加载。Banner 放到导航下方、地图上方，支持触摸横滑、按钮和键盘，单张隐藏切换控件，零张保留现有标题区。

试点路线为大潭郊遊徑（现有 `hk-cty_1`）。黄泥涌水塘公园是当前数据标注的起终点。候选图为 [Minghong 的公园照片](https://commons.wikimedia.org/wiki/File:Wong_Nai_Chung_Reservoir_Park_2.jpg) 和 [Wpcpey 的水塘航拍](https://commons.wikimedia.org/wiki/File:Wong_Nai_Chung_Reservoir_2017.jpg)，文件页许可栏均列出 CC BY-SA 4.0。照片可标注为起终点景观，展示时保留作者、来源与许可，按许可处理裁剪等修改。

## 迁移顺序

1. 确认域名代理、源站资源与证书，配置独立的测试环境。登记数据库和私有对象的异机备份及恢复验证。发布产物使用独立版本目录，保留现有版本用于切回。
2. 导入现有公开路线和来源信息，保持旧详情链接可用。批量导入按来源记录 ID 更新，模拟数据继续保留演示标记。
3. 实现路线列表、详情与轨迹读取接口，先用大潭郊遊徑验证完整读取与导出，再逐步替换前端内置目录。
4. 两张候选图先登记作者、来源和许可证，审核后入私有原图区并生成尺寸变体。公开对象确认可访问后，发布关联，接入顶部 Banner。先为少量热门路线配图，之后再增加定时采集。
