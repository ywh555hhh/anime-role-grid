/**
 * 匿名保存的幂等键：什么时候复用、什么时候换新。
 *
 * 服务端用 `Idempotency-Key` 把「同一次提交的重试」收敛到同一行 saves。
 * 但 key 只认「重试」、不认「内容」：如果调用方在失败后改动内容却继续复用旧 key，
 * 服务端（哪怕做了内容比对）要么回旧记录、要么 409；
 * 客户端自己先按内容决定 key，才不会走到那一步。
 *
 * 规则：
 *   * 模板或内容（title + 槽位）没变 → 复用上一次未成功的 key（真·重试，不双写）；
 *   * 内容变了 → 换新 key（这是一次新的保存，必须真正落库）。
 */

/** 一次保存的幂等身份：哪个模板、哪份内容、用哪个 key。 */
export interface SaveAttempt {
    templateId: string
    fingerprint: string
    key: string
}

/** 指纹输入：只含真正会落库的字段，客户端本地字段（imageId/图片池）不算内容。 */
export interface SaveContentInput {
    templateId: string
    customTitle?: string | null
    items: ReadonlyArray<{
        label?: string
        imgUrl?: string
        character?: {
            name?: string
            image?: string
            bangumiId?: number
            category?: string
            subjectType?: string
        } | null
    }>
}

/**
 * 把存档内容序列化成稳定字符串（字段顺序固定，可选值统一成 null）。
 *
 * 不用 JSON.stringify(原始对象) 直接当指纹：对象键顺序取决于赋值历史，
 * 同样的内容可能得到不同的串，进而误判「内容变了」而多写一行。
 * 也不做哈希：直接比字符串更直观，且 64 KiB 上限下内存开销可以忽略。
 */
export function saveContentFingerprint(input: SaveContentInput): string {
    const items = input.items.map((item) => ({
        label: item.label ?? null,
        imgUrl: item.imgUrl ?? null,
        character: item.character
            ? {
                name: item.character.name ?? null,
                image: item.character.image ?? null,
                bangumiId: item.character.bangumiId ?? null,
                category: item.character.category ?? null,
                subjectType: item.character.subjectType ?? null,
            }
            : null,
    }))

    return JSON.stringify({
        templateId: input.templateId,
        customTitle: input.customTitle ?? null,
        items,
    })
}

/**
 * 决定这次保存用哪个 key。
 *
 * @param previous  上一次未成功的保存（没有则传 null）
 * @param fingerprint 本次内容的指纹（saveContentFingerprint 的结果）
 * @param generateKey 生成新 key；默认 UUID（测试可注入固定值）
 */
export function planSaveAttempt(
    previous: SaveAttempt | null,
    templateId: string,
    fingerprint: string,
    generateKey: () => string = () => crypto.randomUUID(),
): SaveAttempt {
    if (previous && previous.templateId === templateId && previous.fingerprint === fingerprint) {
        return previous
    }
    return { templateId, fingerprint, key: generateKey() }
}
