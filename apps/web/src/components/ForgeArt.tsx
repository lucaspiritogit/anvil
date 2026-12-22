import type { JSX } from 'react'
import forge from '@public/art/forge.png'

export function ForgeArt(): JSX.Element {
  return (
    <>
      <img src={forge} alt="" draggable={false} data-testid="overview-forge"
      className="absolute top-0 -right-[140px] h-[884px] w-[1160px] max-w-none select-none [image-rendering:pixelated] max-[700px]:h-[442px] max-[700px]:w-[580px]" />
      <span aria-hidden="true" className="absolute inset-0 bg-linear-to-r from-canvas from-10% to-transparent to-60%" />
    </>
  )
}
