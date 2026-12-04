/**
 * 匿名写入共用的隐私工具：IP 哈希 + Referer 归一化（Pages Functions 公共件）。
 *
 * 为什么单独抽出来：`/api/save` 与 `/api/template/create` 各自内联了一份
 * `SHA-256(ip + PRIVACY_SALT)`。同一个盐、同一个算法意味着两张表里的哈希可以
 * 互相验证 —— 拿到 `custom_templates.author_ip_hash`，就能在 `saves.user_hash`
 * 里找出同一个人建过哪些存档；反过来也能把「谁建了这个模板」从 UV 统计里反查出来。
 *
 * 现在改为按用途派生：`PRIVACY_SALT` 仍然只有一个（不新增部署配置），
 * 但摘要输入带用途前缀，save 与 ugc 两个用途的哈希互不可比。
 */

/** 允许的哈希用途：save = 存档，ugc = 用户建模板 */
export type IpHashPurpose = 'save' | 'ugc';

/**
 * 用途前缀。
 *
 * 用 `\0` 分隔各段，避免 `ip + salt` 之类的简单拼接产生歧义
 * （例如 IP `1.2.3.4` + 盐 `save...` 与另一组值拼出同样的字节串）。
 * 前缀里带产品名，防止同一个盐被复用到别的项目时哈希撞上。
 */
const PURPOSE_PREFIX: Record<IpHashPurpose, string> = {
    save: 'oshigrid:ip:save',
    ugc: 'oshigrid:ip:ugc',
};

/**
 * 按用途派生 IP 哈希（SHA-256，十六进制小写，64 字符）。
 *
 * 盐只来自环境变量；缺失时直接抛错，调用方负责转成 5xx 并拒绝写入 ——
 * 硬编码盐等于把 IPv4 哈希变成可穷举的指纹。
 */
export async function hashIpForPurpose(
    ip: string,
    salt: string,
    purpose: IpHashPurpose,
): Promise<string> {
    if (!salt) throw new Error('PRIVACY_SALT is not configured');

    const material = `${PURPOSE_PREFIX[purpose]}\u0000${ip}\u0000${salt}`;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 落库主机名长度上限（够放任何正常域名，挡掉把整条 URL 塞进来的玩法） */
const MAX_REFERER_HOST_LENGTH = 100;

/**
 * 允许落库的主机名形状：小写字母 / 数字 / 点 / 连字符，首尾不能是点或连字符。
 * 这条正则同时挡掉 IPv6 字面量（`[::1]`）、`host:port`、以及任何试图把
 * 路径 / 查询串混进来的值。
 */
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

/**
 * 从 Referer 请求头里只取来源主机名；拿不到合法域名就返回 null（丢弃）。
 *
 * 为什么不再存完整 Referer：完整值带路径与查询串（分享链接里可能含用户标识），
 * 和同一行的 `user_hash`、`device_type` 放在一起，就成了一条「谁、用什么设备、
 * 从哪个具体页面来」的可关联记录。埋点只需要域名这一级。
 *
 * 接受 `http(s)://host[:port]/...`，返回小写 host（去尾点、不含端口）。
 * 非 web 协议（`javascript:`、`data:`）、带凭据的 URL、非 URL 的自定义值
 * （例如旧文档里的 `"qrcode"`）一律丢弃 —— 不认识的来源不进库。
 */
export function extractRefererHost(referer: string | null | undefined): string | null {
    if (!referer) return null;

    let parsed: URL;
    try {
        parsed = new URL(referer.trim());
    } catch {
        return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // `https://user:pass@host/`：凭据本身就不该落库，整条来源丢弃
    if (parsed.username || parsed.password) return null;

    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host.length > MAX_REFERER_HOST_LENGTH) return null;
    if (!HOST_PATTERN.test(host)) return null;

    return host;
}
