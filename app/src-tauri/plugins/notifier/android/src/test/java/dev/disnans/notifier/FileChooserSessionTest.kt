package dev.disnans.notifier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FileChooserSessionTest {
  private val camera = Asked(photoPath = "/cache/disnans-share/a/photo.jpg", multiple = false)
  private val manyFiles = Asked(photoPath = null, multiple = true)
  private val oneFile = Asked(photoPath = null, multiple = false)

  /** What is left after Android recreated the activity or the process: the saved state only */
  private fun recreated(from: FileChooserSession<String>) = FileChooserSession<String>(from.asked)

  private fun opened(what: Asked) = FileChooserSession<String>().apply { ask("page", what) }

  @Test fun aPhotoReturnsToThePageThatAsked() {
    assertEquals(Answer(ChooserDelivery.PAGE, camera, "page"), opened(camera).answer(ok = true, files = 1))
  }

  @Test fun aPhotoTakenWhileTheActivityWasRecreatedGoesToTheComposer() {
    assertEquals(ChooserDelivery.COMPOSER, recreated(opened(camera)).answer(ok = true, files = 1)?.delivery)
  }

  @Test fun filesPickedWhileTheActivityWasRecreatedGoToTheComposer() {
    assertEquals(ChooserDelivery.COMPOSER, recreated(opened(manyFiles)).answer(ok = true, files = 2)?.delivery)
  }

  @Test fun aSingleFileIsNotPutIntoTheComposer() {
    assertEquals(ChooserDelivery.LOST, recreated(opened(oneFile)).answer(ok = true, files = 1)?.delivery)
  }

  @Test fun cancellingDeliversNothing() {
    assertEquals(ChooserDelivery.CANCELLED, opened(camera).answer(ok = false, files = 0)?.delivery)
    assertEquals(ChooserDelivery.CANCELLED, recreated(opened(camera)).answer(ok = false, files = 0)?.delivery)
  }

  @Test fun aPhotoThatNeverArrivedIsAFailure() {
    assertEquals(ChooserDelivery.EMPTY, opened(camera).answer(ok = true, files = 0)?.delivery)
    assertEquals(ChooserDelivery.EMPTY, recreated(opened(camera)).answer(ok = true, files = 0)?.delivery)
  }

  @Test fun aResultIsAnsweredOnce() {
    val session = opened(camera)
    session.answer(ok = true, files = 1)
    assertNull(session.answer(ok = true, files = 1))
  }

  @Test fun anUnansweredCallbackIsHandedBackToBeClosed() {
    val session = FileChooserSession<String>()
    assertNull(session.ask("first", camera))
    assertEquals("first", session.ask("second", camera))
  }
}
