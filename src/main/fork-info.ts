/**
 * 本地 fork 构建标识。
 *
 * fork 与上游版本号不同（aramgg_banma_city 0.0.x），也不能用上游更新源：上游安装包会覆盖 fork 的改动。
 * 因此 fork 构建的自动更新只认 fork 自己的 GitHub Release：CI 在 fork-v* 标签上把 Windows 安装包、
 * latest.yml 一起挂到 Release，客户端从 releases/latest/download 读取 latest.yml，后台下载后点「重启安装」。
 * 同步上游仍要手动合并源码后发新的 fork 版本。
 */
export const IS_FORK_BUILD = true
export const FORK_LABEL = '4K-fork'
export const FORK_REPO = 'orangelee89/aramgg_client'
// GitHub 会把 releases/latest/download/<文件> 重定向到最新正式 Release 的同名附件。
export const FORK_UPDATE_FEED_URL = `https://github.com/${FORK_REPO}/releases/latest/download`
export const FORK_RELEASES_URL = `https://github.com/${FORK_REPO}/releases/latest`
// fork 自己的对局收集端（Cloudflare Worker，源码在 cloud/match-collector）。只有打包后的 fork 构建会用。
export const FORK_MATCH_COLLECTOR_ORIGIN = 'https://banma-match-collector.match-collector.workers.dev'
// fork 自己的推荐计算服务（Cloudflare Worker，算法在私有仓库，不随安装包发布）。只有打包后的 fork 构建会用。
export const FORK_ADVISOR_CLOUD_ORIGIN = 'https://banma-advisor.match-collector.workers.dev'
export const FORK_UPDATE_NOTICE = 'fork 构建只从 fork 自己的 GitHub Release 更新'
