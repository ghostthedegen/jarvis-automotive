'use strict'
/**
 * electron-builder afterPack hook: give JARVIS.exe its icon and version info.
 *
 * electron-builder does this with rcedit, a Windows program, so building on
 * Linux or WSL needs Wine — which is the one thing this machine does not
 * have. resedit is a pure-JavaScript PE resource editor and does the same job
 * anywhere, so signAndEditExecutable is off in electron-builder.yml and this
 * runs instead. Only the icon group and the version strings are replaced; every
 * other resource in the exe (including Electron's asar integrity record) is
 * written back untouched.
 *
 * Code signing is a separate step this does not attempt. See desktop/README.md.
 */

const fs = require('node:fs')
const path = require('node:path')

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return
  const ResEdit = await import('resedit')
  const { appInfo } = context.packager
  const exePath = path.join(context.appOutDir, `${appInfo.productFilename}.exe`)
  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico')

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true })
  const res = ResEdit.NtExecutableResource.from(exe)

  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath))
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)
  const target = groups[0] ?? { id: 1, lang: 1033 }
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    target.id,
    target.lang,
    icon.icons.map((i) => i.data),
  )

  const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries)
  if (vi) {
    const version = appInfo.version.split('.').map((n) => Number.parseInt(n, 10) || 0)
    while (version.length < 4) version.push(0)
    vi.setFileVersion(...version, 1033)
    vi.setProductVersion(...version, 1033)
    for (const lang of vi.getAllLanguagesForStringValues()) {
      vi.setStringValues(lang, {
        ProductName: 'JARVIS Automotive',
        FileDescription: 'JARVIS Automotive',
        CompanyName: appInfo.companyName || 'JARVIS Automotive',
        LegalCopyright: appInfo.copyright || '',
        InternalName: appInfo.productFilename,
        OriginalFilename: `${appInfo.productFilename}.exe`,
        ProductVersion: appInfo.version,
        FileVersion: appInfo.version,
      })
    }
    vi.outputToResourceEntries(res.entries)
  }

  res.outputResource(exe)
  fs.writeFileSync(exePath, Buffer.from(exe.generate()))
  console.log(`  • set icon and version info  file=${path.relative(process.cwd(), exePath)}`)
}
